/**
 * Decides what Google Drive sync should do with each scene. Pure, so every case
 * can be tested without Google.
 *
 * Each side is compared with the baseline recorded at the last successful sync:
 * the local content hash, and Drive's file `version`, which Drive bumps on every
 * change to the file. A side "changed" if it differs from its baseline.
 */

export type LocalScene = {
  id: string;
  /** Hash of the content that matters for sync, e.g. elements and name */
  hash: string;
  /** No elements: an empty scene is never worth uploading on its own */
  isEmpty: boolean;
  /**
   * The blank scene every browser starts with, untouched: replaced by Drive's
   * scenes on a device's first sync. Other empty scenes are kept.
   */
  isStarter?: boolean;
};

export type RemoteScene = {
  fileId: string;
  /** From the file's appProperties, linking it to a scene */
  sceneId: string;
  version: string;
  modifiedTime: string;
};

export type Baseline = {
  sceneId: string;
  fileId: string;
  hash: string;
  version: string;
};

export type SyncInput = {
  local: LocalScene[];
  /** Scenes deleted on this device since the last sync */
  deleted: string[];
  remote: RemoteScene[];
  baselines: Baseline[];
};

export type SyncAction =
  /** fileId null creates a new Drive file */
  | { type: "upload"; sceneId: string; fileId: string | null }
  | { type: "download"; sceneId: string; fileId: string }
  /** Keep the local version in the scene, and add Drive's as a new scene */
  | { type: "conflict"; sceneId: string; fileId: string }
  /** asNew: give it a new scene ID, as the given one is taken by another file */
  | { type: "import"; sceneId: string; fileId: string; asNew: boolean }
  | { type: "trashRemote"; sceneId: string; fileId: string }
  | { type: "deleteLocal"; sceneId: string }
  /** Drop the baseline and any deletion record */
  | { type: "forget"; sceneId: string };

const byNewestFirst = (a: RemoteScene, b: RemoteScene) =>
  b.modifiedTime.localeCompare(a.modifiedTime);

export const planSync = ({
  local,
  deleted,
  remote,
  baselines,
}: SyncInput): SyncAction[] => {
  const localById = new Map(local.map((scene) => [scene.id, scene]));
  const baselineById = new Map(baselines.map((b) => [b.sceneId, b]));
  const deletedIds = new Set(deleted);

  // Grouped so the plan below can run in a safe order: imports first, so a
  // device is never left with no scenes, and local deletions last.
  const imports: SyncAction[] = [];
  const changes: SyncAction[] = [];
  const localDeletions: SyncAction[] = [];
  const cleanup: SyncAction[] = [];

  // Normally one file per scene. Duplicates can appear, e.g. from a Drive copy:
  // sync against the known file, or else the newest, and import the rest.
  const filesBySceneId = new Map<string, RemoteScene[]>();
  for (const file of remote) {
    const files = filesBySceneId.get(file.sceneId) ?? [];
    files.push(file);
    filesBySceneId.set(file.sceneId, files);
  }
  const remoteById = new Map<string, RemoteScene>();
  for (const [sceneId, files] of filesBySceneId) {
    const knownFileId = baselineById.get(sceneId)?.fileId;
    const primary =
      files.find((file) => file.fileId === knownFileId) ??
      [...files].sort(byNewestFirst)[0];
    remoteById.set(sceneId, primary);
    for (const file of files) {
      if (file !== primary) {
        imports.push({
          type: "import",
          sceneId,
          fileId: file.fileId,
          asNew: true,
        });
      }
    }
  }

  // On a device's first sync, the untouched starter scene every browser gets is
  // replaced rather than kept next to Drive's scenes.
  const isFirstSync = baselines.length === 0 && remoteById.size > 0;

  const sceneIds = new Set([
    ...localById.keys(),
    ...remoteById.keys(),
    ...baselineById.keys(),
    ...deletedIds,
  ]);

  for (const sceneId of sceneIds) {
    const localScene = localById.get(sceneId);
    const remoteScene = remoteById.get(sceneId);
    const base = baselineById.get(sceneId);

    const remoteChanged =
      !!remoteScene &&
      (!base ||
        remoteScene.version !== base.version ||
        remoteScene.fileId !== base.fileId);

    if (localScene) {
      const localChanged = !base || localScene.hash !== base.hash;

      if (remoteScene) {
        if (!base) {
          // the same scene on both sides with no shared history
          changes.push(
            localScene.isEmpty
              ? { type: "download", sceneId, fileId: remoteScene.fileId }
              : { type: "conflict", sceneId, fileId: remoteScene.fileId },
          );
        } else if (localChanged && remoteChanged) {
          changes.push({
            type: "conflict",
            sceneId,
            fileId: remoteScene.fileId,
          });
        } else if (localChanged) {
          changes.push({ type: "upload", sceneId, fileId: remoteScene.fileId });
        } else if (remoteChanged) {
          changes.push({
            type: "download",
            sceneId,
            fileId: remoteScene.fileId,
          });
        }
      } else if (base) {
        // the Drive file is gone: in the trash, deleted, or no longer shared
        changes.push(
          localChanged
            ? { type: "upload", sceneId, fileId: null }
            : { type: "deleteLocal", sceneId },
        );
      } else if (!localScene.isEmpty) {
        changes.push({ type: "upload", sceneId, fileId: null });
      } else if (isFirstSync && localScene.isStarter) {
        localDeletions.push({ type: "deleteLocal", sceneId });
      }
    } else if (deletedIds.has(sceneId)) {
      if (!remoteScene) {
        cleanup.push({ type: "forget", sceneId });
      } else if (base && !remoteChanged) {
        changes.push({
          type: "trashRemote",
          sceneId,
          fileId: remoteScene.fileId,
        });
      } else {
        // changed in Drive after the last sync: the edit wins over the delete
        imports.push({
          type: "import",
          sceneId,
          fileId: remoteScene.fileId,
          asNew: false,
        });
      }
    } else if (remoteScene) {
      imports.push({
        type: "import",
        sceneId,
        fileId: remoteScene.fileId,
        asNew: false,
      });
    } else if (base) {
      cleanup.push({ type: "forget", sceneId });
    }
  }

  return [...imports, ...changes, ...localDeletions, ...cleanup];
};
