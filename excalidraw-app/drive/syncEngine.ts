/**
 * Runs one Google Drive sync: lists both sides, asks `planSync` what to do,
 * and carries it out.
 *
 * It works against two small interfaces, so it can be tested with in-memory
 * fakes. `localScenes.ts` and `driveScenes.ts` provide the real ones.
 */

import { DriveError } from "./driveClient";
import { planSync } from "./syncPlan";

import type { Baseline, RemoteScene, SyncAction } from "./syncPlan";

type SyncElement = {
  id: string;
  version: number;
  versionNonce: number;
  isDeleted?: boolean;
};

export type SceneContent = {
  name: string;
  elements: readonly SyncElement[];
  appState: Record<string, unknown>;
  /** Images used by the scene, keyed by file ID */
  files: Record<string, unknown>;
};

export type LocalSceneSummary = {
  id: string;
  name: string;
  elements: readonly SyncElement[];
};

export interface LocalScenes {
  list(): Promise<LocalSceneSummary[]>;
  read(id: string): Promise<SceneContent | null>;
  /**
   * Creates or replaces a scene. With `expectedHash`, replaces it only if it
   * still has that hash, as it may have been edited since it was listed.
   * Returns the hash of what was stored, or null if skipped.
   */
  write(
    id: string,
    content: SceneContent,
    options: { expectedHash: string | null },
  ): Promise<string | null>;
  /** Returns false if it couldn't be removed, e.g. the device's last scene */
  remove(id: string): Promise<boolean>;
  rename(id: string, name: string): Promise<void>;
  createId(): string;
}

export interface DriveScenes {
  ensureFolder(knownFolderId: string | null): Promise<string>;
  list(): Promise<RemoteScene[]>;
  download(fileId: string): Promise<SceneContent>;
  upload(args: {
    fileId: string | null;
    sceneId: string;
    folderId: string;
    content: SceneContent;
  }): Promise<{ fileId: string; version: string; modifiedTime: string }>;
  /** Current version, or null if the file is gone or in the trash */
  getVersion(fileId: string): Promise<string | null>;
  trash(fileId: string): Promise<void>;
}

export type SyncState = {
  folderId: string | null;
  baselines: Record<string, Baseline>;
  /** Scenes deleted on this device that Drive doesn't know about yet */
  deleted: string[];
};

export type SyncReport = {
  uploaded: number;
  downloaded: number;
  imported: number;
  conflicts: number;
  trashed: number;
  deletedLocally: number;
  /** Left for the next run, e.g. because something changed mid-sync */
  skipped: number;
  errors: Error[];
};

/** A fast, non-cryptographic hash (cyrb53): enough to notice changes */
const hashString = (value: string) => {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < value.length; i++) {
    const char = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ char, 2654435761);
    h2 = Math.imul(h2 ^ char, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
};

/**
 * What counts as a change for sync: the name and the drawn elements, not the
 * scroll position, zoom or other view state. Every element edit bumps its
 * version, so versions stand in for content.
 */
export const hashScene = (name: string, elements: readonly SyncElement[]) =>
  hashString(
    [
      name,
      ...elements
        .filter((element) => !element.isDeleted)
        .map(
          (element) =>
            `${element.id}:${element.version}:${element.versionNonce}`,
        )
        .sort(),
    ].join("\n"),
  );

/** The names new scenes get, e.g. "Scene 1" */
const DEFAULT_NAME = /^Scene \d+$/;

export const isAuthError = (error: unknown) =>
  error instanceof DriveError && error.status === 401;

const formatConflictTime = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(
    2,
    "0",
  )}-${String(date.getDate()).padStart(2, "0")} ${String(
    date.getHours(),
  ).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;

export const runSync = async ({
  local,
  drive,
  state: initialState,
  saveState,
  now = () => new Date(),
}: {
  local: LocalScenes;
  drive: DriveScenes;
  state: SyncState;
  /** Called after every step, so an interrupted run doesn't redo work */
  saveState: (state: SyncState) => Promise<void>;
  now?: () => Date;
}): Promise<{ state: SyncState; report: SyncReport }> => {
  const state: SyncState = structuredClone(initialState);
  const report: SyncReport = {
    uploaded: 0,
    downloaded: 0,
    imported: 0,
    conflicts: 0,
    trashed: 0,
    deletedLocally: 0,
    skipped: 0,
    errors: [],
  };

  const commit = async () => saveState(structuredClone(state));

  const folderId = await drive.ensureFolder(state.folderId);
  if (state.folderId !== folderId) {
    state.folderId = folderId;
    await commit();
  }

  const remote = await drive.list();
  const remoteByFileId = new Map(remote.map((file) => [file.fileId, file]));
  const localScenes = await local.list();
  const localHashes = new Map(
    localScenes.map((scene) => [
      scene.id,
      hashScene(scene.name, scene.elements),
    ]),
  );

  // a deletion record only matters while the scene is gone locally
  const localIds = new Set(localHashes.keys());
  if (state.deleted.some((id) => localIds.has(id))) {
    state.deleted = state.deleted.filter((id) => !localIds.has(id));
    await commit();
  }

  const plan = planSync({
    local: localScenes.map((scene) => ({
      id: scene.id,
      hash: localHashes.get(scene.id)!,
      isEmpty: !scene.elements.some((element) => !element.isDeleted),
      isStarter:
        localScenes.length === 1 &&
        DEFAULT_NAME.test(scene.name) &&
        !scene.elements.some((element) => !element.isDeleted),
    })),
    deleted: state.deleted,
    remote,
    baselines: Object.values(state.baselines),
  });

  const localNames = new Map(
    localScenes.map((scene) => [scene.id, scene.name]),
  );

  /**
   * A scene from Drive with the same name as one only on this device, e.g.
   * two "Scene 1"s on a new device: rename this device's one, so the two can
   * be told apart. Scenes that were synced before are left alone.
   */
  const renameClashingLocalScenes = async (
    name: string,
    importedId: string,
  ) => {
    for (const [id, localName] of localNames) {
      if (id === importedId || localName !== name || state.baselines[id]) {
        continue;
      }
      const taken = new Set(localNames.values());
      let newName = `${name} (this device)`;
      for (let n = 2; taken.has(newName); n++) {
        newName = `${name} (this device ${n})`;
      }
      await local.rename(id, newName);
      localNames.set(id, newName);
    }
  };

  const setBaseline = (
    sceneId: string,
    fileId: string,
    hash: string,
    version: string,
  ) => {
    state.baselines[sceneId] = { sceneId, fileId, hash, version };
    state.deleted = state.deleted.filter((id) => id !== sceneId);
  };

  const forget = (sceneId: string) => {
    delete state.baselines[sceneId];
    state.deleted = state.deleted.filter((id) => id !== sceneId);
  };

  const upload = async (
    sceneId: string,
    fileId: string | null,
    content: SceneContent,
  ) => {
    const result = await drive.upload({ fileId, sceneId, folderId, content });
    setBaseline(
      sceneId,
      result.fileId,
      hashScene(content.name, content.elements),
      result.version,
    );
  };

  const execute = async (action: SyncAction) => {
    switch (action.type) {
      case "upload": {
        const content = await local.read(action.sceneId);
        if (!content) {
          report.skipped++;
          return;
        }
        if (action.fileId) {
          // Drive has no conditional upload, so check just before writing
          // that nothing changed since the listing
          const listed = remoteByFileId.get(action.fileId)?.version ?? null;
          const current = await drive.getVersion(action.fileId);
          if (current !== listed) {
            report.skipped++;
            return;
          }
        }
        await upload(action.sceneId, action.fileId, content);
        report.uploaded++;
        return;
      }

      case "download": {
        const content = await drive.download(action.fileId);
        const hash = await local.write(action.sceneId, content, {
          expectedHash: localHashes.get(action.sceneId) ?? null,
        });
        if (hash === null) {
          report.skipped++;
          return;
        }
        setBaseline(
          action.sceneId,
          action.fileId,
          hash,
          remoteByFileId.get(action.fileId)!.version,
        );
        report.downloaded++;
        return;
      }

      case "import": {
        const content = await drive.download(action.fileId);
        const version = remoteByFileId.get(action.fileId)!.version;
        let sceneId = action.sceneId;
        if (action.asNew || localIds.has(action.sceneId)) {
          // a copy of another scene's file: give it its own scene ID, and
          // write that to the file, so it isn't seen as a duplicate again
          sceneId = local.createId();
          await local.write(sceneId, content, { expectedHash: null });
          await upload(sceneId, action.fileId, content);
        } else {
          const hash = await local.write(sceneId, content, {
            expectedHash: null,
          });
          setBaseline(sceneId, action.fileId, hash!, version);
        }
        localNames.set(sceneId, content.name);
        await renameClashingLocalScenes(content.name, sceneId);
        report.imported++;
        return;
      }

      case "conflict": {
        const remoteContent = await drive.download(action.fileId);
        const localContent = await local.read(action.sceneId);
        if (!localContent) {
          report.skipped++;
          return;
        }
        if (!state.baselines[action.sceneId]) {
          // No shared history, e.g. after this browser's sync records were
          // lost. If both sides hold the same content, it's not a conflict.
          const remoteHash = hashScene(
            remoteContent.name,
            remoteContent.elements,
          );
          if (
            remoteHash === hashScene(localContent.name, localContent.elements)
          ) {
            setBaseline(
              action.sceneId,
              action.fileId,
              remoteHash,
              remoteByFileId.get(action.fileId)!.version,
            );
            return;
          }
        }
        // Drive's version becomes a new scene, here and in Drive
        const copyId = local.createId();
        const copy = {
          ...remoteContent,
          name: `${remoteContent.name} (conflict ${formatConflictTime(now())})`,
        };
        await local.write(copyId, copy, { expectedHash: null });
        await upload(copyId, null, copy);
        await commit();
        // and this device's version stays in the scene
        await upload(action.sceneId, action.fileId, localContent);
        report.conflicts++;
        return;
      }

      case "trashRemote": {
        await drive.trash(action.fileId);
        forget(action.sceneId);
        report.trashed++;
        return;
      }

      case "deleteLocal": {
        if (await local.remove(action.sceneId)) {
          report.deletedLocally++;
        }
        // If it can't be removed, e.g. as the device's last scene, it's kept
        // and syncs again as a new scene, so nothing is lost.
        forget(action.sceneId);
        return;
      }

      case "forget": {
        forget(action.sceneId);
      }
    }
  };

  for (const action of plan) {
    try {
      await execute(action);
      await commit();
    } catch (error: any) {
      if (isAuthError(error)) {
        throw error;
      }
      console.error("Drive sync step failed", action, error);
      report.errors.push(error);
    }
  }

  return { state, report };
};
