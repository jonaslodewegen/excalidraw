import { getDefaultAppState } from "@excalidraw/excalidraw/appState";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import { clear, createStore, set } from "idb-keyval";
import { vi } from "vitest";

import type { FileId } from "@excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { STORAGE_KEYS } from "../app_constants";
import { createLocalScenes } from "../drive/localScenes";
import { hashScene } from "../drive/syncEngine";
import {
  createScene,
  deleteScene,
  onSceneDeleted,
  refreshSceneIndex,
  renameScene,
} from "../scenes/sceneManager";
import { getSceneIndex, loadStoredScene } from "../scenes/sceneStore";

import type { SceneContent } from "../drive/syncEngine";

const scenesStore = createStore("excalidraw-scenes-db", "scenes-store");
const filesStore = createStore("files-db", "files-store");

const rect = (id: string) => API.createElement({ type: "rectangle", id });

const createEditor = (elements: readonly any[] = []) => {
  const editor = {
    elements: [...elements] as readonly any[],
    appState: { ...getDefaultAppState() } as Record<string, any>,
    files: {} as Record<string, any>,
    historyCleared: 0,
  };
  const api = {
    getSceneElementsIncludingDeleted: () => editor.elements,
    getSceneElements: () => editor.elements.filter((el) => !el.isDeleted),
    getAppState: () => editor.appState,
    getFiles: () => editor.files,
    updateScene: (scene: { elements?: readonly any[]; appState?: any }) => {
      if (scene.elements) {
        editor.elements = scene.elements;
      }
      if (scene.appState) {
        editor.appState = { ...editor.appState, ...scene.appState };
      }
    },
    addFiles: (files: { id: string }[]) => {
      for (const file of files) {
        editor.files[file.id] = file;
      }
    },
    history: { clear: () => editor.historyCleared++ },
    setToast: () => {},
  } as unknown as ExcalidrawImperativeAPI;
  return { editor, api };
};

const content = (
  name: string,
  elements: readonly any[] = [rect(`${name}-rect`)],
  files: Record<string, unknown> = {},
): SceneContent => ({
  name,
  elements,
  appState: { viewBackgroundColor: "#a5d8ff", scrollX: 999 },
  files,
});

describe("local scenes for Drive sync", () => {
  let collaborating: boolean;

  beforeEach(async () => {
    localStorage.clear();
    await clear(scenesStore);
    await clear(filesStore);
    refreshSceneIndex();
    collaborating = false;
  });

  const setup = (elements: readonly any[] = []) => {
    const { editor, api } = createEditor(elements);
    const local = createLocalScenes({
      api,
      isCollaborating: () => collaborating,
    });
    return { editor, api, local };
  };

  describe("list and read", () => {
    it("lists every scene, the open one from the canvas", async () => {
      const { editor, api, local } = setup([rect("first")]);
      const firstId = getSceneIndex().activeSceneId;
      await createScene(api, "Second");
      editor.elements = [rect("second")];

      const scenes = await local.list();

      expect(
        scenes.map((s) => [s.name, s.elements.map((el) => el.id)]),
      ).toEqual([
        ["Scene 1", ["first"]],
        ["Second", ["second"]],
      ]);
      expect(scenes[0].id).toBe(firstId);
    });

    it("reads the open scene from storage during collaboration, not the room's canvas", async () => {
      const { editor, local } = setup();
      localStorage.setItem(
        STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS,
        JSON.stringify([rect("mine")]),
      );
      editor.elements = [rect("room")];
      collaborating = true;

      const [scene] = await local.list();

      expect(scene.elements.map((el) => el.id)).toEqual(["mine"]);
    });

    it("includes an inactive scene's images", async () => {
      const { api, local } = setup([
        API.createElement({
          type: "image",
          id: "img",
          fileId: "file-1" as FileId,
        }),
      ]);
      const firstId = getSceneIndex().activeSceneId;
      await set("file-1", { id: "file-1", dataURL: "data:x" }, filesStore);
      await createScene(api);

      const scene = await local.read(firstId);

      expect(Object.keys(scene!.files)).toEqual(["file-1"]);
    });
  });

  describe("write", () => {
    it("adds a scene that is new on this device", async () => {
      const { local } = setup();

      const hash = await local.write("from-drive", content("Imported"), {
        expectedHash: null,
      });

      expect(hash).toBeTruthy();
      expect(getSceneIndex().scenes.map((s) => s.name)).toContain("Imported");
      const stored = await loadStoredScene("from-drive");
      expect(stored?.elements.map((el) => el.id)).toEqual(["Imported-rect"]);
    });

    it("updates and renames an inactive scene", async () => {
      const { api, local } = setup([rect("old")]);
      const firstId = getSceneIndex().activeSceneId;
      await createScene(api);

      await local.write(firstId, content("Renamed", [rect("new")]), {
        expectedHash: null,
      });

      const index = getSceneIndex();
      expect(index.scenes.find((s) => s.id === firstId)?.name).toBe("Renamed");
      expect(
        (await loadStoredScene(firstId))?.elements.map((el) => el.id),
      ).toEqual(["new"]);
    });

    it("updates the open scene, keeping the user's view and theme, and clearing undo", async () => {
      const { editor, local } = setup([rect("old")]);
      const id = getSceneIndex().activeSceneId;
      editor.appState = {
        ...editor.appState,
        scrollX: 40,
        theme: "dark",
        name: "Scene 1",
      };
      const expectedHash = hashScene("Scene 1", editor.elements);

      const hash = await local.write(id, content("Updated", [rect("new")]), {
        expectedHash,
      });

      expect(hash).toBeTruthy();
      expect(editor.elements.map((el) => el.id)).toEqual(["new"]);
      expect(editor.appState.scrollX).toBe(40);
      expect(editor.appState.theme).toBe("dark");
      expect(editor.appState.viewBackgroundColor).toBe("#a5d8ff");
      expect(editor.appState.name).toBe("Updated");
      expect(editor.historyCleared).toBe(1);
      expect(
        JSON.parse(
          localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS)!,
        ).map((el: any) => el.id),
      ).toEqual(["new"]);
      expect(getSceneIndex().scenes[0].name).toBe("Updated");
    });

    it("skips the open scene if it was edited since it was listed", async () => {
      const { editor, local } = setup([rect("old")]);
      const id = getSceneIndex().activeSceneId;
      const expectedHash = hashScene("Scene 1", editor.elements);
      editor.elements = [rect("old"), rect("just-drawn")];

      const hash = await local.write(id, content("Updated"), { expectedHash });

      expect(hash).toBeNull();
      expect(editor.elements.map((el) => el.id)).toEqual(["old", "just-drawn"]);
    });

    it("never writes into the open scene during collaboration", async () => {
      const { editor, local } = setup([rect("room")]);
      const id = getSceneIndex().activeSceneId;
      collaborating = true;

      expect(
        await local.write(id, content("Updated"), { expectedHash: null }),
      ).toBeNull();
      expect(editor.elements.map((el) => el.id)).toEqual(["room"]);
    });

    it("saves downloaded images so they show up and survive file cleanup", async () => {
      const { api, local } = setup();
      await createScene(api); // so the written scene is inactive

      await local.write(
        "pics",
        content(
          "Pics",
          [
            API.createElement({
              type: "image",
              id: "img",
              fileId: "file-9" as FileId,
            }),
          ],
          {
            "file-9": {
              id: "file-9",
              dataURL: "data:y",
              mimeType: "image/png",
            },
          },
        ),
        { expectedHash: null },
      );

      await vi.waitFor(async () => {
        const { getMany } = await import("idb-keyval");
        const [file] = await getMany(["file-9"], filesStore);
        expect(file?.dataURL).toBe("data:y");
      });
    });
  });

  describe("remove", () => {
    it("removes an inactive scene without reporting it as a user deletion", async () => {
      const { api, local } = setup([rect("a")]);
      const firstId = getSceneIndex().activeSceneId;
      await createScene(api);
      const deletions: string[] = [];
      const unsubscribe = onSceneDeleted((id) => deletions.push(id));

      expect(await local.remove(firstId)).toBe(true);

      unsubscribe();
      expect(getSceneIndex().scenes.map((s) => s.id)).not.toContain(firstId);
      expect(deletions).toEqual([]);
    });

    it("removes the open scene by switching to another", async () => {
      const { api, editor, local } = setup([rect("a")]);
      const firstId = getSceneIndex().activeSceneId;
      const second = await createScene(api);
      editor.elements = [rect("b")];

      expect(await local.remove(second.id)).toBe(true);

      expect(getSceneIndex().activeSceneId).toBe(firstId);
      expect(editor.elements.map((el) => el.id)).toEqual(["a"]);
    });

    it("refuses to remove the last scene", async () => {
      const { local } = setup([rect("a")]);
      expect(await local.remove(getSceneIndex().activeSceneId)).toBe(false);
      expect(getSceneIndex().scenes).toHaveLength(1);
    });
  });

  it("renames through the normal rename, keeping the open scene's undo history", async () => {
    const { editor, local } = setup([rect("a")]);
    const id = getSceneIndex().activeSceneId;

    await local.rename(id, "Scene 1 (this device)");

    expect(getSceneIndex().scenes[0].name).toBe("Scene 1 (this device)");
    expect(editor.appState.name).toBe("Scene 1 (this device)");
    expect(editor.historyCleared).toBe(0);
    expect(editor.elements.map((el) => el.id)).toEqual(["a"]);
  });

  it("reports user deletions, so sync can delete them in Drive", async () => {
    const { api } = setup([rect("a")]);
    const second = await createScene(api);
    const deletions: string[] = [];
    const unsubscribe = onSceneDeleted((id) => deletions.push(id));

    await deleteScene(api, second.id);

    unsubscribe();
    expect(deletions).toEqual([second.id]);
  });

  it("hashes renames as changes", async () => {
    const { api, local } = setup([rect("a")]);
    const id = getSceneIndex().activeSceneId;
    const before = (await local.list())[0];

    await renameScene(api, id, "Renamed");
    const after = (await local.list())[0];

    expect(hashScene(after.name, after.elements)).not.toBe(
      hashScene(before.name, before.elements),
    );
  });
});
