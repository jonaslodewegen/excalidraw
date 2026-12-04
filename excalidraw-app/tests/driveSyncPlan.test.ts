import { planSync } from "../drive/syncPlan";

import type {
  Baseline,
  LocalScene,
  RemoteScene,
  SyncAction,
  SyncInput,
} from "../drive/syncPlan";

const local = (id: string, hash = `h-${id}`, isEmpty = false): LocalScene => ({
  id,
  hash,
  isEmpty,
});

const starter = (id = "starter"): LocalScene => ({
  id,
  hash: `h-${id}`,
  isEmpty: true,
  isStarter: true,
});

const remote = (
  sceneId: string,
  version = "1",
  fileId = `f-${sceneId}`,
  modifiedTime = "2026-12-01T00:00:00Z",
): RemoteScene => ({ sceneId, fileId, version, modifiedTime });

const baseline = (
  sceneId: string,
  hash = `h-${sceneId}`,
  version = "1",
  fileId = `f-${sceneId}`,
): Baseline => ({ sceneId, fileId, hash, version });

const plan = (input: Partial<SyncInput>) =>
  planSync({ local: [], deleted: [], remote: [], baselines: [], ...input });

/** Order-independent comparison */
const sorted = (actions: SyncAction[]) =>
  [...actions].sort((a, b) =>
    JSON.stringify(a).localeCompare(JSON.stringify(b)),
  );

const expectActions = (actual: SyncAction[], expected: SyncAction[]) =>
  expect(sorted(actual)).toEqual(sorted(expected));

describe("planSync", () => {
  describe("scene on both sides, synced before", () => {
    it("does nothing when neither side changed", () => {
      expectActions(
        plan({
          local: [local("a")],
          remote: [remote("a")],
          baselines: [baseline("a")],
        }),
        [],
      );
    });

    it("uploads when only the local copy changed", () => {
      expectActions(
        plan({
          local: [local("a", "h-new")],
          remote: [remote("a")],
          baselines: [baseline("a")],
        }),
        [{ type: "upload", sceneId: "a", fileId: "f-a" }],
      );
    });

    it("downloads when only Drive changed", () => {
      expectActions(
        plan({
          local: [local("a")],
          remote: [remote("a", "2")],
          baselines: [baseline("a")],
        }),
        [{ type: "download", sceneId: "a", fileId: "f-a" }],
      );
    });

    it("keeps both versions when both sides changed", () => {
      expectActions(
        plan({
          local: [local("a", "h-new")],
          remote: [remote("a", "2")],
          baselines: [baseline("a")],
        }),
        [{ type: "conflict", sceneId: "a", fileId: "f-a" }],
      );
    });

    it("treats a file recreated in Drive as a Drive change", () => {
      expectActions(
        plan({
          local: [local("a")],
          remote: [remote("a", "1", "f-other")],
          baselines: [baseline("a")],
        }),
        [{ type: "download", sceneId: "a", fileId: "f-other" }],
      );
    });
  });

  describe("scene only on this device", () => {
    it("uploads a new scene", () => {
      expectActions(plan({ local: [local("a")] }), [
        { type: "upload", sceneId: "a", fileId: null },
      ]);
    });

    it("doesn't upload an empty scene that was never synced", () => {
      expectActions(plan({ local: [local("a", "h-a", true)] }), []);
    });

    it("removes the local copy when the Drive file was deleted and the scene is unchanged", () => {
      expectActions(plan({ local: [local("a")], baselines: [baseline("a")] }), [
        { type: "deleteLocal", sceneId: "a" },
      ]);
    });

    it("re-uploads as a new file when the Drive file was deleted but the scene changed", () => {
      expectActions(
        plan({ local: [local("a", "h-new")], baselines: [baseline("a")] }),
        [{ type: "upload", sceneId: "a", fileId: null }],
      );
    });
  });

  describe("scene only in Drive", () => {
    it("imports a scene this device has never seen", () => {
      expectActions(plan({ remote: [remote("a")] }), [
        { type: "import", sceneId: "a", fileId: "f-a", asNew: false },
      ]);
    });

    it("re-imports a synced scene that vanished locally without a deletion", () => {
      expectActions(
        plan({ remote: [remote("a")], baselines: [baseline("a")] }),
        [{ type: "import", sceneId: "a", fileId: "f-a", asNew: false }],
      );
    });
  });

  describe("deleted on this device", () => {
    it("moves the Drive file to the trash when Drive is unchanged", () => {
      expectActions(
        plan({
          deleted: ["a"],
          remote: [remote("a")],
          baselines: [baseline("a")],
        }),
        [{ type: "trashRemote", sceneId: "a", fileId: "f-a" }],
      );
    });

    it("restores the scene when Drive changed after it was synced, as the edit wins", () => {
      expectActions(
        plan({
          deleted: ["a"],
          remote: [remote("a", "2")],
          baselines: [baseline("a")],
        }),
        [{ type: "import", sceneId: "a", fileId: "f-a", asNew: false }],
      );
    });

    it("forgets the deletion once the Drive file is gone too", () => {
      expectActions(plan({ deleted: ["a"], baselines: [baseline("a")] }), [
        { type: "forget", sceneId: "a" },
      ]);
    });
  });

  describe("cleanup", () => {
    it("forgets a baseline when the scene is gone from both sides", () => {
      expectActions(plan({ baselines: [baseline("a")] }), [
        { type: "forget", sceneId: "a" },
      ]);
    });
  });

  describe("first sync on a second device", () => {
    it("replaces the empty starter scene with the scenes from Drive", () => {
      expectActions(
        plan({
          local: [starter()],
          remote: [remote("a"), remote("b")],
        }),
        [
          { type: "import", sceneId: "a", fileId: "f-a", asNew: false },
          { type: "import", sceneId: "b", fileId: "f-b", asNew: false },
          { type: "deleteLocal", sceneId: "starter" },
        ],
      );
    });

    it("keeps an empty scene the user made, rather than the starter", () => {
      expectActions(
        plan({ local: [local("ideas", "h-i", true)], remote: [remote("a")] }),
        [{ type: "import", sceneId: "a", fileId: "f-a", asNew: false }],
      );
    });

    it("keeps a starter scene that has content", () => {
      expectActions(
        plan({ local: [local("starter")], remote: [remote("a")] }),
        [
          { type: "import", sceneId: "a", fileId: "f-a", asNew: false },
          { type: "upload", sceneId: "starter", fileId: null },
        ],
      );
    });

    it("keeps empty scenes once anything has been synced", () => {
      expectActions(
        plan({
          local: [local("a"), local("empty", "h-e", true)],
          remote: [remote("a"), remote("b")],
          baselines: [baseline("a")],
        }),
        [{ type: "import", sceneId: "b", fileId: "f-b", asNew: false }],
      );
    });

    it("keeps both when the same scene exists on both sides with no sync history", () => {
      expectActions(plan({ local: [local("a")], remote: [remote("a")] }), [
        { type: "conflict", sceneId: "a", fileId: "f-a" },
      ]);
    });

    it("takes the Drive version over an empty local copy with no sync history", () => {
      expectActions(
        plan({ local: [local("a", "h-a", true)], remote: [remote("a")] }),
        [{ type: "download", sceneId: "a", fileId: "f-a" }],
      );
    });
  });

  describe("duplicate files in Drive for one scene", () => {
    it("syncs against the known file and imports the others as separate scenes", () => {
      expectActions(
        plan({
          local: [local("a")],
          remote: [remote("a", "1", "f-a"), remote("a", "1", "f-copy")],
          baselines: [baseline("a")],
        }),
        [{ type: "import", sceneId: "a", fileId: "f-copy", asNew: true }],
      );
    });

    it("prefers the most recently modified file when none is known", () => {
      expectActions(
        plan({
          remote: [
            remote("a", "1", "f-old", "2026-12-01T00:00:00Z"),
            remote("a", "1", "f-new", "2026-12-02T00:00:00Z"),
          ],
        }),
        [
          { type: "import", sceneId: "a", fileId: "f-new", asNew: false },
          { type: "import", sceneId: "a", fileId: "f-old", asNew: true },
        ],
      );
    });
  });

  it("ignores a deletion for a scene that is still present locally", () => {
    expectActions(
      plan({
        local: [local("a")],
        deleted: ["a"],
        remote: [remote("a")],
        baselines: [baseline("a")],
      }),
      [],
    );
  });

  it("puts imports before local deletions, so a device is never left with no scenes", () => {
    const actions = plan({
      local: [starter()],
      remote: [remote("a")],
    });
    const importAt = actions.findIndex((a) => a.type === "import");
    const deleteAt = actions.findIndex((a) => a.type === "deleteLocal");
    expect(importAt).toBeGreaterThanOrEqual(0);
    expect(importAt).toBeLessThan(deleteAt);
  });
});
