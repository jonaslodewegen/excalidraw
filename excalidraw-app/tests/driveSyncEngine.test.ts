import { DriveError } from "../drive/driveClient";
import { hashScene, runSync } from "../drive/syncEngine";

import type {
  DriveScenes,
  LocalScenes,
  SceneContent,
  SyncState,
} from "../drive/syncEngine";

// ---------------------------------------------------------------------------
// Fakes: one Drive shared by any number of devices
// ---------------------------------------------------------------------------

type FakeFile = {
  fileId: string;
  sceneId: string;
  version: number;
  modifiedTime: string;
  trashed: boolean;
  content: SceneContent;
};

class FakeDrive implements DriveScenes {
  files = new Map<string, FakeFile>();
  folderId: string | null = null;
  private counter = 0;
  private clock = 0;
  failNextDownload = false;
  failWithAuthError = false;
  /** Runs just before an upload, to simulate another device racing it */
  beforeUpload: (() => void) | null = null;

  private tick = () =>
    new Date(Date.UTC(2026, 11, 1) + ++this.clock * 1000).toISOString();

  async ensureFolder(known: string | null) {
    this.checkAuth();
    if (!this.folderId) {
      this.folderId = "folder-1";
    }
    return known ?? this.folderId;
  }

  async list() {
    this.checkAuth();
    return [...this.files.values()]
      .filter((file) => !file.trashed)
      .map((file) => ({
        fileId: file.fileId,
        sceneId: file.sceneId,
        version: String(file.version),
        modifiedTime: file.modifiedTime,
      }));
  }

  async download(fileId: string) {
    this.checkAuth();
    if (this.failNextDownload) {
      this.failNextDownload = false;
      throw new Error("network error");
    }
    return structuredClone(this.files.get(fileId)!.content);
  }

  async getVersion(fileId: string) {
    const file = this.files.get(fileId);
    return file && !file.trashed ? String(file.version) : null;
  }

  async upload({
    fileId,
    sceneId,
    content,
  }: {
    fileId: string | null;
    sceneId: string;
    folderId: string;
    content: SceneContent;
  }) {
    this.checkAuth();
    this.beforeUpload?.();
    this.beforeUpload = null;
    const existing = fileId ? this.files.get(fileId) : undefined;
    const file: FakeFile = existing
      ? {
          ...existing,
          sceneId,
          version: existing.version + 1,
          modifiedTime: this.tick(),
          content: structuredClone(content),
        }
      : {
          fileId: `file-${++this.counter}`,
          sceneId,
          version: 1,
          modifiedTime: this.tick(),
          trashed: false,
          content: structuredClone(content),
        };
    this.files.set(file.fileId, file);
    return {
      fileId: file.fileId,
      version: String(file.version),
      modifiedTime: file.modifiedTime,
    };
  }

  async trash(fileId: string) {
    this.files.get(fileId)!.trashed = true;
  }

  /** Simulates someone editing a file in Drive directly */
  touch(fileId: string, content: Partial<SceneContent>) {
    const file = this.files.get(fileId)!;
    file.content = { ...file.content, ...content };
    file.version++;
    file.modifiedTime = this.tick();
  }

  /** Simulates "Make a copy" in Drive, which keeps the appProperties */
  copy(fileId: string) {
    const file = this.files.get(fileId)!;
    const copy = { ...structuredClone(file), fileId: `file-${++this.counter}` };
    copy.modifiedTime = this.tick();
    this.files.set(copy.fileId, copy);
    return copy.fileId;
  }

  byScene(sceneId: string) {
    return [...this.files.values()].filter(
      (file) => file.sceneId === sceneId && !file.trashed,
    );
  }

  private checkAuth() {
    if (this.failWithAuthError) {
      throw new DriveError("Invalid Credentials", 401);
    }
  }
}

let elementCounter = 0;
const element = (id = `el-${++elementCounter}`) => ({
  id,
  version: 1,
  versionNonce: Math.floor(Math.random() * 1e9),
  isDeleted: false,
});

const scene = (name: string, elements = [element()]): SceneContent => ({
  name,
  elements,
  appState: { viewBackgroundColor: "#ffffff" },
  files: {},
});

class FakeDevice implements LocalScenes {
  scenes = new Map<string, SceneContent>();
  state: SyncState = { folderId: null, baselines: {}, deleted: [] };
  savedStates = 0;
  /** Simulates the user editing the open scene while a download is in flight */
  editDuringWrite: string | null = null;
  private counter = 0;

  constructor(readonly name: string) {}

  async list() {
    return [...this.scenes].map(([id, content]) => ({
      id,
      name: content.name,
      elements: content.elements,
    }));
  }

  async read(id: string) {
    const content = this.scenes.get(id);
    return content ? structuredClone(content) : null;
  }

  async write(
    id: string,
    content: SceneContent,
    { expectedHash }: { expectedHash: string | null },
  ) {
    if (this.editDuringWrite === id) {
      this.editDuringWrite = null;
      this.edit(id);
    }
    const current = this.scenes.get(id);
    if (
      expectedHash &&
      current &&
      hashScene(current.name, current.elements) !== expectedHash
    ) {
      return null;
    }
    this.scenes.set(id, structuredClone(content));
    return hashScene(content.name, content.elements);
  }

  async remove(id: string) {
    if (this.scenes.size <= 1) {
      return false;
    }
    return this.scenes.delete(id);
  }

  createId() {
    return `${this.name}-new-${++this.counter}`;
  }

  // --- user actions
  add(id: string, content = scene(id)) {
    this.scenes.set(id, content);
  }
  edit(id: string) {
    const content = this.scenes.get(id)!;
    this.scenes.set(id, {
      ...content,
      elements: [...content.elements, element()],
    });
  }
  /** Both a user action and LocalScenes.rename; applies immediately */
  async rename(id: string, name: string) {
    this.scenes.set(id, { ...this.scenes.get(id)!, name });
  }
  delete(id: string) {
    this.scenes.delete(id);
    if (this.state.baselines[id]) {
      this.state.deleted.push(id);
    }
  }

  names() {
    return [...this.scenes.values()].map((content) => content.name).sort();
  }
}

const sync = async (device: FakeDevice, drive: FakeDrive) => {
  const result = await runSync({
    local: device,
    drive,
    state: device.state,
    saveState: async (state) => {
      device.state = structuredClone(state);
      device.savedStates++;
    },
    // local time, as conflict names show the user's own clock
    now: () => new Date(2026, 11, 4, 20, 15),
  });
  device.state = structuredClone(result.state);
  return result.report;
};

const elementIds = (content: SceneContent | undefined) =>
  content?.elements.map((el: any) => el.id).sort();

// ---------------------------------------------------------------------------

describe("Drive sync engine", () => {
  let drive: FakeDrive;
  let laptop: FakeDevice;
  let phone: FakeDevice;

  beforeEach(() => {
    drive = new FakeDrive();
    laptop = new FakeDevice("laptop");
    phone = new FakeDevice("phone");
  });

  it("uploads new scenes and records what was synced", async () => {
    laptop.add("plans", scene("Plans"));

    const report = await sync(laptop, drive);

    expect(report.uploaded).toBe(1);
    const [file] = drive.byScene("plans");
    expect(file.content.name).toBe("Plans");
    expect(laptop.state.baselines.plans).toMatchObject({
      fileId: file.fileId,
      version: "1",
    });
    expect(laptop.state.folderId).toBe("folder-1");
  });

  it("does nothing on a second run with no changes", async () => {
    laptop.add("plans");
    await sync(laptop, drive);

    const report = await sync(laptop, drive);

    expect(report).toMatchObject({ uploaded: 0, downloaded: 0, imported: 0 });
    expect(drive.byScene("plans")[0].version).toBe(1);
  });

  it("brings scenes to a second device, replacing its empty starter scene", async () => {
    laptop.add("plans", scene("Plans"));
    laptop.add("ideas", scene("Ideas"));
    await sync(laptop, drive);
    phone.add("starter", scene("Scene 1", []));

    await sync(phone, drive);

    expect(phone.names()).toEqual(["Ideas", "Plans"]);
    expect(elementIds(phone.scenes.get("plans"))).toEqual(
      elementIds(laptop.scenes.get("plans")),
    );
  });

  describe("connecting a device that already has its own scenes", () => {
    beforeEach(async () => {
      laptop.add("old-1", scene("Scene 1"));
      laptop.add("old-2", scene("Scene 2"));
      await sync(laptop, drive);
    });

    it("keeps both sets, and renames this device's scene when names clash", async () => {
      phone.add("new-1", scene("Scene 1"));
      phone.add("new-3", scene("Scene 3"));

      await sync(phone, drive);

      expect(phone.names()).toEqual([
        "Scene 1",
        "Scene 1 (this device)",
        "Scene 2",
        "Scene 3",
      ]);
      expect(phone.scenes.get("new-1")?.name).toBe("Scene 1 (this device)");
      expect(phone.scenes.get("old-1")?.name).toBe("Scene 1");
      // and the laptop gets the phone's scenes under the new names
      await sync(laptop, drive);
      expect(laptop.names()).toEqual(phone.names());
    });

    it("finds a free name if '(this device)' is taken too", async () => {
      phone.add("new-1", scene("Scene 1"));
      phone.add("new-x", scene("Scene 1 (this device)"));

      await sync(phone, drive);

      expect(phone.scenes.get("new-1")?.name).toBe("Scene 1 (this device 2)");
    });

    it("keeps an empty scene the user made, but replaces the untouched starter", async () => {
      phone.add("ideas", scene("Ideas", []));
      phone.add("starter", scene("Scene 1", []));

      await sync(phone, drive);

      expect(phone.scenes.has("ideas")).toBe(true);
      // two scenes, so neither is the untouched starter: both stay
      expect(phone.scenes.has("starter")).toBe(true);
    });
  });

  it("never renames scenes that were synced before, even with the same name", async () => {
    laptop.add("a", scene("Plans"));
    await sync(laptop, drive);
    await sync(phone, drive);
    phone.add("b", scene("Plans"));
    await sync(phone, drive);

    await sync(laptop, drive);

    expect(laptop.names()).toEqual(["Plans", "Plans"]);
  });

  it("carries edits and renames from one device to the other", async () => {
    laptop.add("plans", scene("Plans"));
    await sync(laptop, drive);
    await sync(phone, drive);

    laptop.edit("plans");
    laptop.rename("plans", "Roadmap");
    await sync(laptop, drive);
    const report = await sync(phone, drive);

    expect(report.downloaded).toBe(1);
    expect(phone.scenes.get("plans")?.name).toBe("Roadmap");
    expect(elementIds(phone.scenes.get("plans"))).toEqual(
      elementIds(laptop.scenes.get("plans")),
    );
  });

  it("carries images with the scene", async () => {
    laptop.add("pics", {
      ...scene("Pics"),
      files: {
        "file-a": { id: "file-a", dataURL: "data:image/png;base64,AA" },
      },
    });
    await sync(laptop, drive);

    await sync(phone, drive);

    expect(phone.scenes.get("pics")?.files).toEqual({
      "file-a": { id: "file-a", dataURL: "data:image/png;base64,AA" },
    });
  });

  describe("conflicts", () => {
    it("doesn't make conflict copies when sync history was lost but both sides match", async () => {
      laptop.add("plans", scene("Plans"));
      laptop.add("ideas", scene("Ideas"));
      await sync(laptop, drive);
      // e.g. site data cleared, then the same scenes restored from a file
      laptop.state = { folderId: null, baselines: {}, deleted: [] };

      const report = await sync(laptop, drive);

      expect(report.conflicts).toBe(0);
      expect(laptop.names()).toEqual(["Ideas", "Plans"]);
      expect([...drive.files.values()]).toHaveLength(2);
      expect(Object.keys(laptop.state.baselines).sort()).toEqual([
        "ideas",
        "plans",
      ]);
    });

    it("keeps both versions on both devices when both edited", async () => {
      laptop.add("plans", scene("Plans"));
      await sync(laptop, drive);
      await sync(phone, drive);

      laptop.edit("plans");
      phone.edit("plans");
      await sync(laptop, drive);
      const report = await sync(phone, drive);
      await sync(laptop, drive);

      expect(report.conflicts).toBe(1);
      expect(phone.names()).toEqual([
        "Plans",
        "Plans (conflict 2026-12-04 20:15)",
      ]);
      // both devices end up with the same two versions, and nothing is lost
      expect(laptop.names()).toEqual(phone.names());
      const versions = (device: FakeDevice) =>
        [...device.scenes.values()].map((c) => elementIds(c)).sort();
      expect(versions(laptop)).toEqual(versions(phone));
    });

    it("doesn't overwrite a Drive change that lands just before uploading", async () => {
      laptop.add("plans");
      await sync(laptop, drive);
      const fileId = laptop.state.baselines.plans.fileId;

      laptop.edit("plans");
      drive.beforeUpload = null;
      // another device updates the file between listing and uploading
      const origList = drive.list.bind(drive);
      drive.list = async () => {
        const listed = await origList();
        drive.touch(fileId, { name: "Changed elsewhere" });
        return listed;
      };
      const report = await sync(laptop, drive);

      expect(report.uploaded).toBe(0);
      expect(report.skipped).toBe(1);
      expect(drive.files.get(fileId)!.content.name).toBe("Changed elsewhere");

      // the next run sees both changes and keeps both
      drive.list = origList;
      const next = await sync(laptop, drive);
      expect(next.conflicts).toBe(1);
    });

    it("skips a download if the scene was edited meanwhile, then keeps both next time", async () => {
      laptop.add("plans");
      await sync(laptop, drive);
      await sync(phone, drive);

      laptop.edit("plans");
      await sync(laptop, drive);
      phone.editDuringWrite = "plans";
      const report = await sync(phone, drive);

      expect(report.downloaded).toBe(0);
      expect(report.skipped).toBe(1);
      const next = await sync(phone, drive);
      expect(next.conflicts).toBe(1);
    });
  });

  describe("deletions", () => {
    it("moves a scene deleted on one device to the Drive trash, and removes it elsewhere", async () => {
      laptop.add("plans");
      laptop.add("ideas");
      await sync(laptop, drive);
      await sync(phone, drive);

      laptop.delete("ideas");
      const report = await sync(laptop, drive);
      await sync(phone, drive);

      expect(report.trashed).toBe(1);
      expect(drive.byScene("ideas")).toHaveLength(0);
      expect([...drive.files.values()].some((f) => f.trashed)).toBe(true);
      expect(phone.scenes.has("ideas")).toBe(false);
      expect(laptop.state.deleted).toEqual([]);
      expect(laptop.state.baselines.ideas).toBeUndefined();
    });

    it("restores a deleted scene that was edited on another device", async () => {
      laptop.add("plans");
      laptop.add("ideas");
      await sync(laptop, drive);
      await sync(phone, drive);

      laptop.delete("ideas");
      phone.edit("ideas");
      await sync(phone, drive);
      await sync(laptop, drive);

      expect(laptop.scenes.has("ideas")).toBe(true);
      expect(elementIds(laptop.scenes.get("ideas"))).toEqual(
        elementIds(phone.scenes.get("ideas")),
      );
      expect(laptop.state.deleted).toEqual([]);
    });

    it("won't remove a device's last scene", async () => {
      laptop.add("only");
      await sync(laptop, drive);
      await drive.trash(laptop.state.baselines.only.fileId);

      await sync(laptop, drive);

      expect(laptop.scenes.has("only")).toBe(true);
    });
  });

  describe("duplicates in Drive", () => {
    it("imports a Drive copy once, as a separate scene", async () => {
      laptop.add("plans", scene("Plans"));
      await sync(laptop, drive);
      drive.copy(laptop.state.baselines.plans.fileId);

      const first = await sync(laptop, drive);
      const second = await sync(laptop, drive);

      expect(first.imported).toBe(1);
      expect(second.imported).toBe(0);
      expect(laptop.scenes.size).toBe(2);
      // the copy now carries its own scene ID, so it's no longer a duplicate
      expect(drive.byScene("plans")).toHaveLength(1);
    });
  });

  describe("failures", () => {
    it("carries on after one scene fails, and retries it next time", async () => {
      laptop.add("a");
      laptop.add("b");
      await sync(laptop, drive);
      await sync(phone, drive);
      laptop.edit("a");
      laptop.edit("b");
      await sync(laptop, drive);

      drive.failNextDownload = true;
      const report = await sync(phone, drive);

      expect(report.downloaded).toBe(1);
      expect(report.errors).toHaveLength(1);
      const retry = await sync(phone, drive);
      expect(retry.downloaded).toBe(1);
      expect(retry.errors).toHaveLength(0);
    });

    it("stops at once on an expired login, leaving the state as it was", async () => {
      laptop.add("a");
      await sync(laptop, drive);
      const before = structuredClone(laptop.state);
      laptop.edit("a");
      drive.failWithAuthError = true;

      await expect(sync(laptop, drive)).rejects.toMatchObject({ status: 401 });
      expect(laptop.state).toEqual(before);
    });

    it("saves progress after each step, so an interrupted run isn't redone", async () => {
      laptop.add("a");
      laptop.add("b");

      await sync(laptop, drive);

      expect(laptop.savedStates).toBeGreaterThanOrEqual(2);
    });
  });

  it("ignores scroll and other view state when deciding what changed", () => {
    const elements = [element("x")];
    expect(hashScene("A", elements)).toBe(hashScene("A", [...elements]));
    expect(hashScene("A", elements)).not.toBe(hashScene("B", elements));
    expect(hashScene("A", [{ ...elements[0], isDeleted: true } as any])).toBe(
      hashScene("A", []),
    );
  });
});
