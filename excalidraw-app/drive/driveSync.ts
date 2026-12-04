/**
 * When Drive sync runs, and its status for the UI.
 *
 * Runs right after connecting, a little while after drawing stops (and at
 * least every couple of minutes while it doesn't), when the tab comes back,
 * when the network returns, and every few minutes to pick up other devices'
 * changes. One tab syncs at a time.
 */

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { appJotaiStore, atom } from "../app-jotai";
import { onSceneDeleted } from "../scenes/sceneManager";

import {
  driveConnectionAtom,
  getDriveAccessToken,
  getDriveAccount,
  invalidateDriveToken,
} from "./driveConnection";
import { createDriveScenes } from "./driveScenes";
import { createLocalScenes } from "./localScenes";
import { isAuthError, runSync } from "./syncEngine";
import {
  loadSyncState,
  queueDeletion,
  saveSyncState,
  takePendingDeletions,
} from "./syncStateStore";

import type { SyncReport } from "./syncEngine";

export type DriveSyncStatus = {
  phase: "idle" | "syncing" | "error";
  lastSyncedAt: number | null;
  error: string | null;
};

export const driveSyncStatusAtom = atom<DriveSyncStatus>({
  phase: "idle",
  lastSyncedAt: null,
  error: null,
});

/** Wait this long after the last change, so a burst of edits is one upload */
export const CHANGE_DELAY_MS = 15 * 1000;
/** ...but don't hold back changes for longer than this while drawing */
export const MAX_CHANGE_WAIT_MS = 2 * 60 * 1000;
/** Check for other devices' changes this often while the tab is visible */
export const POLL_INTERVAL_MS = 5 * 60 * 1000;

const LOCK_NAME = "excalidraw-drive-sync";

type Deps = {
  api: ExcalidrawImperativeAPI;
  isCollaborating: () => boolean;
};

let deps: Deps | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let firstPendingChangeAt: number | null = null;
let running: Promise<void> | null = null;
let runAgain = false;

const setStatus = (update: Partial<DriveSyncStatus>) =>
  appJotaiStore.set(driveSyncStatusAtom, {
    ...appJotaiStore.get(driveSyncStatusAtom),
    ...update,
  });

const describeProblems = (report: SyncReport) =>
  report.errors.length === 1
    ? `Couldn't sync one scene: ${report.errors[0].message}`
    : `Couldn't sync ${report.errors.length} scenes. Retrying soon.`;

const performSync = async () => {
  const account = getDriveAccount();
  if (!deps || !account || !getDriveAccessToken()) {
    return;
  }
  const accountId = account.permissionId;
  const { api, isCollaborating } = deps;

  setStatus({ phase: "syncing" });
  try {
    const state = await loadSyncState(accountId);
    // only scenes Drive has seen need deleting there
    const pending = (await takePendingDeletions(accountId)).filter(
      (id) => state.baselines[id] && !state.deleted.includes(id),
    );
    if (pending.length) {
      state.deleted.push(...pending);
      await saveSyncState(accountId, state);
    }

    const { state: next, report } = await runSync({
      local: createLocalScenes({ api, isCollaborating }),
      drive: createDriveScenes(getDriveAccessToken),
      state,
      saveState: (progress) => saveSyncState(accountId, progress),
    });
    await saveSyncState(accountId, next);

    if (report.conflicts) {
      api.setToast({
        message:
          report.conflicts === 1
            ? "A scene changed on two devices. Both versions were kept."
            : `${report.conflicts} scenes changed on two devices. Both versions were kept.`,
        closable: true,
      });
    }
    setStatus(
      report.errors.length
        ? { phase: "error", error: describeProblems(report) }
        : { phase: "idle", error: null, lastSyncedAt: Date.now() },
    );
    if (report.errors.length || report.skipped) {
      // something changed mid-sync or failed: try again shortly
      scheduleDriveSync(CHANGE_DELAY_MS);
    }
  } catch (error: any) {
    console.error("Drive sync failed", error);
    if (isAuthError(error)) {
      invalidateDriveToken();
      setStatus({
        phase: "error",
        error: "Reconnect Google Drive to keep syncing.",
      });
    } else {
      setStatus({
        phase: "error",
        error: error?.message || "Drive sync failed. Retrying soon.",
      });
      scheduleDriveSync(MAX_CHANGE_WAIT_MS);
    }
  }
};

/** Runs a sync now, or after the current one if one is in progress */
export const syncDriveNow = async (): Promise<void> => {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  firstPendingChangeAt = null;
  if (running) {
    runAgain = true;
    return running;
  }
  const locks: LockManager | undefined = (navigator as any).locks;
  const run: Promise<void> = (
    locks
      ? // another tab already syncing does the job for both
        locks
          .request(LOCK_NAME, { ifAvailable: true }, (lock) =>
            lock ? performSync() : undefined,
          )
          .then(() => undefined)
      : performSync()
  ).finally(() => {
    running = null;
    if (runAgain) {
      runAgain = false;
      scheduleDriveSync(0);
    }
  });
  running = run;
  return run;
};

/**
 * Asks for a sync after `delayMs`, replacing any pending one, so a burst of
 * edits pushes it back. It never waits beyond MAX_CHANGE_WAIT_MS after the
 * first pending request, so continuous drawing still syncs.
 */
export const scheduleDriveSync = (delayMs = CHANGE_DELAY_MS) => {
  if (!deps || !getDriveAccessToken()) {
    return;
  }
  const now = Date.now();
  firstPendingChangeAt ??= now;
  const runAt = Math.min(
    now + delayMs,
    firstPendingChangeAt + MAX_CHANGE_WAIT_MS,
  );
  if (timer) {
    clearTimeout(timer);
  }
  timer = setTimeout(() => {
    timer = null;
    syncDriveNow();
  }, Math.max(0, runAt - now));
};

/** Starts sync for this page. Returns a function that stops it. */
export const startDriveSync = (nextDeps: Deps) => {
  deps = nextDeps;

  const onVisible = () => {
    if (!document.hidden) {
      scheduleDriveSync(1000);
    }
  };
  const onOnline = () => scheduleDriveSync(0);
  window.addEventListener("focus", onVisible);
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", onOnline);

  const poll = setInterval(() => {
    if (!document.hidden) {
      scheduleDriveSync(0);
    }
  }, POLL_INTERVAL_MS);

  // sync straight away whenever a connection is made
  let wasConnected =
    appJotaiStore.get(driveConnectionAtom).status === "connected";
  const unsubscribeConnection = appJotaiStore.sub(driveConnectionAtom, () => {
    const isConnected =
      appJotaiStore.get(driveConnectionAtom).status === "connected";
    if (isConnected && !wasConnected) {
      scheduleDriveSync(0);
    }
    wasConnected = isConnected;
  });
  if (wasConnected) {
    scheduleDriveSync(0);
  }

  // the user's deletions are sent to Drive, even if made while disconnected
  const unsubscribeDeletions = onSceneDeleted((sceneId) => {
    const account = getDriveAccount();
    if (account) {
      queueDeletion(account.permissionId, sceneId)
        .then(() => scheduleDriveSync(2000))
        .catch((error) => console.error(error));
    }
  });

  return () => {
    window.removeEventListener("focus", onVisible);
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("online", onOnline);
    clearInterval(poll);
    unsubscribeConnection();
    unsubscribeDeletions();
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    firstPendingChangeAt = null;
    deps = null;
  };
};
