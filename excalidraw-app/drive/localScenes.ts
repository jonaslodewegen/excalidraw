/**
 * This browser's side of sync (`LocalScenes`), over the scene storage from
 * `scenes/`. The open scene is read from the canvas, which is ahead of storage,
 * except during collaboration, when the canvas holds the room's content.
 */

import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import { clearAppStateForLocalStorage } from "@excalidraw/excalidraw/appState";
import {
  restoreAppState,
  restoreElements,
} from "@excalidraw/excalidraw/data/restore";
import { randomId } from "@excalidraw/common";
import {
  getNonDeletedElements,
  isInitializedImageElement,
} from "@excalidraw/element";

import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";

import { STORAGE_KEYS } from "../app_constants";
import { LocalData } from "../data/LocalData";
import { importFromLocalStorage } from "../data/localStorage";
import { updateBrowserStateVersion } from "../data/tabSync";
import {
  deleteScene,
  refreshSceneIndex,
  renameScene,
  withSceneLock,
} from "../scenes/sceneManager";
import {
  commitActiveScene,
  getSceneIndex,
  loadStoredScene,
  saveSceneIndex,
  saveStoredScene,
} from "../scenes/sceneStore";

import { hashScene } from "./syncEngine";

import type { LocalScenes, SceneContent } from "./syncEngine";
import type { SceneMeta } from "../scenes/sceneStore";

const imageFileIds = (elements: readonly ExcalidrawElement[]) =>
  elements.reduce((ids, element) => {
    if (isInitializedImageElement(element) && !element.isDeleted) {
      ids.push(element.fileId);
    }
    return ids;
  }, [] as FileId[]);

/** The images a scene uses, from memory where loaded, else from storage */
const collectFiles = async (
  elements: readonly ExcalidrawElement[],
  loaded: BinaryFiles,
): Promise<BinaryFiles> => {
  const files: BinaryFiles = {};
  const missing: FileId[] = [];
  for (const id of imageFileIds(elements)) {
    if (loaded[id]) {
      files[id] = loaded[id];
    } else {
      missing.push(id);
    }
  }
  if (missing.length) {
    const { loadedFiles } = await LocalData.fileStorage.getFiles(missing);
    for (const file of loadedFiles) {
      files[file.id] = file;
    }
  }
  return files;
};

const withName = (
  scenes: readonly SceneMeta[],
  id: string,
  name: string,
): SceneMeta[] =>
  scenes.some((scene) => scene.id === id)
    ? scenes.map((scene) => (scene.id === id ? { ...scene, name } : scene))
    : [...scenes, { id, name, createdAt: Date.now() }];

export const createLocalScenes = ({
  api,
  isCollaborating,
}: {
  api: ExcalidrawImperativeAPI;
  isCollaborating: () => boolean;
}): LocalScenes => {
  const openSceneElements = (): readonly ExcalidrawElement[] =>
    isCollaborating()
      ? importFromLocalStorage().elements
      : api.getSceneElementsIncludingDeleted();

  return {
    async list() {
      const index = getSceneIndex();
      return Promise.all(
        index.scenes.map(async (scene) => ({
          id: scene.id,
          name: scene.name,
          elements:
            scene.id === index.activeSceneId
              ? openSceneElements()
              : (await loadStoredScene(scene.id))?.elements ?? [],
        })),
      );
    },

    async read(id) {
      const index = getSceneIndex();
      const meta = index.scenes.find((scene) => scene.id === id);
      if (!meta) {
        return null;
      }

      let elements: readonly ExcalidrawElement[];
      let appState: Partial<AppState>;
      let loaded: BinaryFiles = {};
      if (id === index.activeSceneId) {
        elements = openSceneElements();
        if (isCollaborating()) {
          appState = importFromLocalStorage().appState ?? {};
        } else {
          appState = api.getAppState();
          loaded = api.getFiles();
        }
      } else {
        const stored = await loadStoredScene(id);
        if (!stored) {
          return null;
        }
        elements = stored.elements;
        appState = stored.appState;
      }

      const visible = getNonDeletedElements(elements);
      return {
        name: meta.name,
        elements: visible,
        appState: clearAppStateForLocalStorage(appState),
        files: await collectFiles(visible, loaded),
      } as SceneContent;
    },

    write: (id, content, { expectedHash }) =>
      withSceneLock(async () => {
        const elements = restoreElements(
          content.elements as readonly ExcalidrawElement[],
          null,
          { repairBindings: true, deleteInvisibleElements: true },
        );
        const files = content.files as BinaryFiles;
        const index = getSceneIndex();
        const meta = index.scenes.find((scene) => scene.id === id);

        if (id === index.activeSceneId) {
          if (isCollaborating()) {
            return null;
          }
          if (
            expectedHash &&
            meta &&
            hashScene(meta.name, api.getSceneElementsIncludingDeleted()) !==
              expectedHash
          ) {
            return null;
          }
          LocalData.flushSave();
          const viewBackgroundColor =
            (content.appState.viewBackgroundColor as string | undefined) ??
            api.getAppState().viewBackgroundColor;
          // keep the user's own view: scroll, zoom, theme, open panels
          commitActiveScene(
            {
              elements,
              appState: {
                ...api.getAppState(),
                name: content.name,
                viewBackgroundColor,
              },
            },
            { ...index, scenes: withName(index.scenes, id, content.name) },
          );
          api.updateScene({
            elements,
            appState: { name: content.name, viewBackgroundColor },
            captureUpdate: CaptureUpdateAction.NEVER,
          });
          // undo deltas from before would mix the two versions
          api.history.clear();
          const fileList = Object.values(files) as BinaryFileData[];
          if (fileList.length) {
            api.addFiles(fileList);
          }
        } else {
          if (expectedHash && meta) {
            const stored = await loadStoredScene(id);
            if (
              stored &&
              hashScene(meta.name, stored.elements) !== expectedHash
            ) {
              return null;
            }
          }
          await saveStoredScene(id, {
            elements,
            appState: clearAppStateForLocalStorage(
              restoreAppState(content.appState as Partial<AppState>, null),
            ),
          });
          saveSceneIndex({
            ...index,
            scenes: withName(index.scenes, id, content.name),
          });
        }

        if (Object.keys(files).length) {
          await LocalData.fileStorage.saveFiles({ elements, files });
        }

        refreshSceneIndex();
        // other open tabs reload the scene and its images on focus
        updateBrowserStateVersion(STORAGE_KEYS.VERSION_DATA_STATE);
        updateBrowserStateVersion(STORAGE_KEYS.VERSION_FILES);
        return hashScene(content.name, elements);
      }),

    async remove(id) {
      if (getSceneIndex().scenes.length <= 1) {
        return false;
      }
      // not reported as a user deletion, or it would be sent back to Drive
      await deleteScene(api, id, { notify: false });
      return true;
    },

    async rename(id, name) {
      // the normal rename, so the open scene keeps its undo history
      await renameScene(api, id, name);
    },

    createId: () => randomId(),
  };
};
