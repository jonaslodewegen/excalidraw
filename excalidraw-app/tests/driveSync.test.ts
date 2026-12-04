import { vi } from "vitest";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { appJotaiStore } from "../app-jotai";
import { DriveError } from "../drive/driveClient";
import {
  connectDrive,
  driveConnectionAtom,
  initDriveConnection,
} from "../drive/driveConnection";
import {
  CHANGE_DELAY_MS,
  MAX_CHANGE_WAIT_MS,
  POLL_INTERVAL_MS,
  driveSyncStatusAtom,
  scheduleDriveSync,
  startDriveSync,
  syncDriveNow,
} from "../drive/driveSync";
import { DRIVE_SCOPE } from "../drive/googleAuth";

import type { SyncState } from "../drive/syncEngine";

const { runSync, states, deletionListeners } = vi.hoisted(() => ({
  runSync: vi.fn(),
  states: new Map<string, any>(),
  deletionListeners: new Set<(id: string) => void>(),
}));

vi.mock("../drive/syncEngine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../drive/syncEngine")>()),
  runSync,
}));
vi.mock("../drive/localScenes", () => ({ createLocalScenes: () => ({}) }));
vi.mock("../drive/driveScenes", () => ({ createDriveScenes: () => ({}) }));
vi.mock("../drive/syncStateStore", () => ({
  loadSyncState: async (id: string) =>
    structuredClone(
      states.get(id) ?? { folderId: null, baselines: {}, deleted: [] },
    ),
  saveSyncState: async (id: string, state: SyncState) => {
    states.set(id, structuredClone(state));
  },
  queueDeletion: async (id: string, sceneId: string) => {
    const key = `${id}:pending`;
    states.set(key, [...(states.get(key) ?? []), sceneId]);
  },
  takePendingDeletions: async (id: string) => {
    const key = `${id}:pending`;
    const pending = states.get(key) ?? [];
    states.set(key, []);
    return pending;
  },
}));
vi.mock("../scenes/sceneManager", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../scenes/sceneManager")>()),
  onSceneDeleted: (listener: (id: string) => void) => {
    deletionListeners.add(listener);
    return () => deletionListeners.delete(listener);
  },
}));

const emptyReport = () => ({
  uploaded: 0,
  downloaded: 0,
  imported: 0,
  conflicts: 0,
  trashed: 0,
  deletedLocally: 0,
  skipped: 0,
  errors: [] as Error[],
});

/** Lets pending promises (sign-in, sync) settle under fake timers */
const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
};

describe("Drive sync scheduling", () => {
  let api: ExcalidrawImperativeAPI;
  let stop: () => void;

  const connect = async () => {
    const pending = connectDrive();
    await settle();
    await pending;
    await settle();
  };

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "Date",
      ],
    });
    vi.stubEnv("VITE_APP_GOOGLE_CLIENT_ID", "test.apps.googleusercontent.com");
    localStorage.clear();
    states.clear();
    deletionListeners.clear();
    runSync.mockReset();
    runSync.mockImplementation(async ({ state }) => ({
      state,
      report: emptyReport(),
    }));
    (window as any).google = {
      accounts: {
        oauth2: {
          initTokenClient: (config: any) => ({
            requestAccessToken: () =>
              queueMicrotask(() =>
                config.callback({
                  access_token: "token-1",
                  expires_in: 3599,
                  scope: DRIVE_SCOPE,
                }),
              ),
          }),
          hasGrantedAllScopes: () => true,
          revoke: (_t: string, done: () => void) => done(),
        },
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              user: {
                emailAddress: "jonas@example.com",
                displayName: "J",
                permissionId: "perm-1",
              },
            }),
            { status: 200 },
          ),
      ),
    );
    appJotaiStore.set(driveSyncStatusAtom, {
      phase: "idle",
      lastSyncedAt: null,
      error: null,
    });
    initDriveConnection();
    api = { setToast: vi.fn() } as unknown as ExcalidrawImperativeAPI;
    stop = startDriveSync({ api, isCollaborating: () => false });
  });

  afterEach(() => {
    stop();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    delete (window as any).google;
  });

  it("does nothing until connected", async () => {
    scheduleDriveSync(0);
    await syncDriveNow();
    vi.advanceTimersByTime(POLL_INTERVAL_MS);
    await settle();

    expect(runSync).not.toHaveBeenCalled();
  });

  it("syncs straight after connecting", async () => {
    await connect();
    vi.advanceTimersByTime(0);
    await settle();

    expect(runSync).toHaveBeenCalledTimes(1);
    expect(appJotaiStore.get(driveSyncStatusAtom)).toMatchObject({
      phase: "idle",
      error: null,
    });
    expect(appJotaiStore.get(driveSyncStatusAtom).lastSyncedAt).not.toBeNull();
  });

  describe("after changes", () => {
    beforeEach(async () => {
      await connect();
      vi.advanceTimersByTime(0);
      await settle();
      runSync.mockClear();
    });

    it("waits for a pause in editing, then syncs once", async () => {
      scheduleDriveSync();
      vi.advanceTimersByTime(5000);
      scheduleDriveSync();
      vi.advanceTimersByTime(5000);
      scheduleDriveSync();

      vi.advanceTimersByTime(CHANGE_DELAY_MS - 1);
      await settle();
      expect(runSync).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      await settle();
      expect(runSync).toHaveBeenCalledTimes(1);
    });

    it("still syncs during continuous editing, at most a couple of minutes later", async () => {
      for (let elapsed = 0; elapsed < MAX_CHANGE_WAIT_MS; elapsed += 5000) {
        scheduleDriveSync();
        vi.advanceTimersByTime(5000);
        await settle();
      }

      expect(runSync).toHaveBeenCalledTimes(1);
    });

    it("checks for other devices' changes periodically", async () => {
      vi.advanceTimersByTime(POLL_INTERVAL_MS);
      // The poll schedules the sync for "now". The fake clock turns a zero
      // delay set inside another timer's callback into 1 ms, unlike browsers.
      vi.advanceTimersByTime(1);
      await settle();

      expect(runSync).toHaveBeenCalledTimes(1);
    });

    it("runs again after the current sync if asked meanwhile", async () => {
      let finish!: () => void;
      runSync.mockImplementationOnce(
        ({ state }) =>
          new Promise((resolve) => {
            finish = () => resolve({ state, report: emptyReport() });
          }),
      );
      const first = syncDriveNow();
      await settle();
      syncDriveNow();
      finish();
      await first;
      vi.advanceTimersByTime(0);
      await settle();

      expect(runSync).toHaveBeenCalledTimes(2);
    });
  });

  it("sends deletions of synced scenes to Drive on the next run", async () => {
    states.set("perm-1", {
      folderId: "folder-1",
      baselines: {
        synced: { sceneId: "synced", fileId: "f1", hash: "h", version: "1" },
      },
      deleted: [],
    });
    await connect();
    vi.advanceTimersByTime(0);
    await settle();
    runSync.mockClear();

    deletionListeners.forEach((listener) => listener("synced"));
    deletionListeners.forEach((listener) => listener("never-synced"));
    await settle();
    vi.advanceTimersByTime(2000);
    await settle();

    expect(runSync).toHaveBeenCalledTimes(1);
    expect(runSync.mock.calls[0][0].state.deleted).toEqual(["synced"]);
  });

  it("records deletions while waiting to reconnect, for later", async () => {
    await connect();
    initDriveConnection(); // as after a reload: account known, no token

    deletionListeners.forEach((listener) => listener("scene-x"));
    await settle();

    expect(states.get("perm-1:pending")).toEqual(["scene-x"]);
  });

  it("asks to reconnect when Drive rejects the login", async () => {
    runSync.mockRejectedValue(new DriveError("Invalid Credentials", 401));

    await connect();
    vi.advanceTimersByTime(0);
    await settle();

    expect(appJotaiStore.get(driveConnectionAtom).status).toBe(
      "needsReconnect",
    );
    expect(appJotaiStore.get(driveSyncStatusAtom)).toMatchObject({
      phase: "error",
      error: expect.stringMatching(/Reconnect/),
    });
  });

  it("shows other failures and retries later", async () => {
    runSync.mockRejectedValueOnce(new Error("Network down"));

    await connect();
    vi.advanceTimersByTime(0);
    await settle();
    expect(appJotaiStore.get(driveSyncStatusAtom)).toMatchObject({
      phase: "error",
      error: "Network down",
    });

    vi.advanceTimersByTime(MAX_CHANGE_WAIT_MS);
    await settle();
    expect(runSync).toHaveBeenCalledTimes(2);
    expect(appJotaiStore.get(driveSyncStatusAtom).phase).toBe("idle");
  });

  it("tells the user when both versions of a scene were kept", async () => {
    runSync.mockImplementation(async ({ state }) => ({
      state,
      report: { ...emptyReport(), conflicts: 1 },
    }));

    await connect();
    vi.advanceTimersByTime(0);
    await settle();

    expect(api.setToast).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringMatching(/Both versions/),
      }),
    );
  });

  it("stops completely when stopped", async () => {
    await connect();
    vi.advanceTimersByTime(0);
    await settle();
    runSync.mockClear();

    stop();
    scheduleDriveSync(0);
    vi.advanceTimersByTime(POLL_INTERVAL_MS * 2);
    await settle();

    expect(runSync).not.toHaveBeenCalled();
    stop = () => {};
  });
});
