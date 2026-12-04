import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import { vi } from "vitest";

import { createDriveScenes } from "../drive/driveScenes";

type Call = { method: string; url: URL; headers: Headers; body: string };

// jsdom's Blob has no .text(), unlike browsers
const readBlob = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });

/** Routes requests to handlers, recording each one */
const mockDrive = (handler: (call: Call) => Response | Promise<Response>) => {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const body =
        init.body instanceof Blob
          ? await readBlob(init.body)
          : (init.body as string) ?? "";
      const call = {
        method: init.method ?? "GET",
        url: new URL(input),
        headers: new Headers(init.headers),
        body,
      };
      calls.push(call);
      return handler(call);
    }),
  );
  return calls;
};

const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

const notFound = () =>
  json({ error: { code: 404, message: "File not found" } }, 404);

const drive = () => createDriveScenes(() => "token-1");

const content = (name = "Plans") => ({
  name,
  elements: [
    API.createElement({ type: "rectangle", id: "rect-1" }),
  ] as readonly any[],
  appState: { viewBackgroundColor: "#ffc9c9" },
  files: {},
});

describe("Drive scenes (requests to the Drive API)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends the access token with every request", async () => {
    const calls = mockDrive(() => json({ files: [] }));
    await drive().list();
    expect(calls[0].headers.get("Authorization")).toBe("Bearer token-1");
  });

  it("turns a missing or expired token into a login error, without a request", async () => {
    const calls = mockDrive(() => json({}));
    await expect(createDriveScenes(() => null).list()).rejects.toMatchObject({
      status: 401,
    });
    expect(calls).toHaveLength(0);
  });

  it("turns Drive errors into DriveError with the status", async () => {
    mockDrive(() =>
      json({ error: { code: 401, message: "Invalid Credentials" } }, 401),
    );
    await expect(drive().list()).rejects.toMatchObject({
      status: 401,
      message: "Invalid Credentials",
    });
  });

  describe("folder", () => {
    it("creates a marked Excalidraw folder when there's none", async () => {
      const calls = mockDrive((call) =>
        call.method === "POST"
          ? json({ id: "folder-new" })
          : json({ files: [] }),
      );

      expect(await drive().ensureFolder(null)).toBe("folder-new");

      const search = calls[0].url.searchParams.get("q")!;
      expect(search).toContain("mimeType='application/vnd.google-apps.folder'");
      expect(search).toContain(
        "appProperties has { key='excalidrawFolder' and value='scenes' }",
      );
      expect(search).toContain("trashed=false");
      expect(JSON.parse(calls[1].body)).toEqual({
        name: "Excalidraw",
        mimeType: "application/vnd.google-apps.folder",
        appProperties: { excalidrawFolder: "scenes" },
      });
    });

    it("reuses an existing folder, e.g. created by another device", async () => {
      const calls = mockDrive(() => json({ files: [{ id: "folder-1" }] }));
      expect(await drive().ensureFolder(null)).toBe("folder-1");
      expect(calls.every((call) => call.method === "GET")).toBe(true);
    });

    it("keeps using the known folder while it exists", async () => {
      mockDrive(() => json({ id: "folder-1", trashed: false }));
      expect(await drive().ensureFolder("folder-1")).toBe("folder-1");
    });

    it("finds or creates another folder if the known one was trashed", async () => {
      mockDrive((call) =>
        call.url.pathname.endsWith("/files/folder-1")
          ? json({ id: "folder-1", trashed: true })
          : json({ files: [{ id: "folder-2" }] }),
      );
      expect(await drive().ensureFolder("folder-1")).toBe("folder-2");
    });
  });

  describe("list", () => {
    it("finds scene files by their marker, across pages, skipping trashed ones", async () => {
      const calls = mockDrive((call) =>
        call.url.searchParams.get("pageToken")
          ? json({
              files: [
                {
                  id: "f2",
                  name: "B.excalidraw",
                  version: "7",
                  modifiedTime: "2026-12-02T00:00:00Z",
                  appProperties: {
                    excalidrawApp: "scene",
                    excalidrawSceneId: "b",
                  },
                },
              ],
            })
          : json({
              nextPageToken: "page-2",
              files: [
                {
                  id: "f1",
                  name: "A.excalidraw",
                  version: "3",
                  modifiedTime: "2026-12-01T00:00:00Z",
                  appProperties: {
                    excalidrawApp: "scene",
                    excalidrawSceneId: "a",
                  },
                },
                // marked as a scene, but missing its ID: ignored
                {
                  id: "f3",
                  name: "C.excalidraw",
                  version: "1",
                  modifiedTime: "2026-12-01T00:00:00Z",
                  appProperties: { excalidrawApp: "scene" },
                },
              ],
            }),
      );

      const files = await drive().list();

      expect(files).toEqual([
        {
          fileId: "f1",
          sceneId: "a",
          version: "3",
          modifiedTime: "2026-12-01T00:00:00Z",
        },
        {
          fileId: "f2",
          sceneId: "b",
          version: "7",
          modifiedTime: "2026-12-02T00:00:00Z",
        },
      ]);
      const search = calls[0].url.searchParams.get("q")!;
      expect(search).toContain(
        "appProperties has { key='excalidrawApp' and value='scene' }",
      );
      expect(search).toContain("trashed=false");
      expect(calls[1].url.searchParams.get("pageToken")).toBe("page-2");
    });
  });

  describe("upload", () => {
    const uploaded = json({
      id: "file-1",
      version: "2",
      modifiedTime: "2026-12-04T00:00:00Z",
    });

    it("creates a new .excalidraw file in the folder, with its scene ID", async () => {
      const calls = mockDrive(() => uploaded.clone());

      const result = await drive().upload({
        fileId: null,
        sceneId: "scene-a",
        folderId: "folder-1",
        content: content("Plans"),
      });

      expect(result).toEqual({
        fileId: "file-1",
        version: "2",
        modifiedTime: "2026-12-04T00:00:00Z",
      });
      const [call] = calls;
      expect(call.method).toBe("POST");
      expect(call.url.origin + call.url.pathname).toBe(
        "https://www.googleapis.com/upload/drive/v3/files",
      );
      expect(call.url.searchParams.get("uploadType")).toBe("multipart");

      const [, metadataPart, contentPart] = call.body.split(/--excalidraw-\w+/);
      const metadata = JSON.parse(metadataPart.split("\r\n\r\n")[1]);
      expect(metadata).toEqual({
        name: "Plans.excalidraw",
        mimeType: "application/vnd.excalidraw+json",
        appProperties: { excalidrawApp: "scene", excalidrawSceneId: "scene-a" },
        parents: ["folder-1"],
      });
      const file = JSON.parse(contentPart.split("\r\n\r\n")[1]);
      expect(file.type).toBe("excalidraw");
      expect(file.elements.map((el: any) => el.id)).toEqual(["rect-1"]);
      expect(file.appState.viewBackgroundColor).toBe("#ffc9c9");
    });

    it("updates an existing file in place, leaving its folder alone", async () => {
      const calls = mockDrive(() => uploaded.clone());

      await drive().upload({
        fileId: "file-1",
        sceneId: "scene-a",
        folderId: "folder-1",
        content: content("Renamed"),
      });

      const [call] = calls;
      expect(call.method).toBe("PATCH");
      expect(call.url.pathname).toBe("/upload/drive/v3/files/file-1");
      expect(call.body).toContain('"name":"Renamed.excalidraw"');
      expect(call.body).not.toContain("parents");
    });

    it("uses a resumable upload for large scenes", async () => {
      const calls = mockDrive((call) =>
        call.url.searchParams.get("uploadType") === "resumable"
          ? new Response(null, {
              status: 200,
              headers: { Location: "https://www.googleapis.com/session/123" },
            })
          : uploaded.clone(),
      );
      const big = content("Big");
      big.files = {
        img: {
          id: "img",
          mimeType: "image/png",
          dataURL: `data:image/png;base64,${"A".repeat(6 * 1024 * 1024)}`,
          created: 1,
        },
      } as any;
      big.elements = [
        API.createElement({ type: "image", id: "i", fileId: "img" as any }),
      ];

      await drive().upload({
        fileId: null,
        sceneId: "big",
        folderId: "folder-1",
        content: big,
      });

      expect(calls).toHaveLength(2);
      expect(calls[0].method).toBe("POST");
      expect(calls[0].headers.get("X-Upload-Content-Type")).toBe(
        "application/vnd.excalidraw+json",
      );
      expect(JSON.parse(calls[0].body).parents).toEqual(["folder-1"]);
      expect(calls[1].method).toBe("PUT");
      expect(calls[1].url.href).toBe("https://www.googleapis.com/session/123");
      expect(calls[1].body.length).toBeGreaterThan(6 * 1024 * 1024);
    });
  });

  describe("download", () => {
    it("restores the scene, taking its name from the file name", async () => {
      const file = {
        type: "excalidraw",
        version: 2,
        source: "test",
        elements: [API.createElement({ type: "ellipse", id: "e-1" })],
        appState: { viewBackgroundColor: "#a5d8ff" },
        files: {},
      };
      const calls = mockDrive((call) =>
        call.url.searchParams.get("alt") === "media"
          ? new Response(JSON.stringify(file), { status: 200 })
          : json({ name: "Roadmap.excalidraw" }),
      );

      const result = await drive().download("file-9");

      expect(result.name).toBe("Roadmap");
      expect(result.elements.map((el) => el.id)).toEqual(["e-1"]);
      expect(result.appState.viewBackgroundColor).toBe("#a5d8ff");
      expect(
        calls.some((call) => call.url.pathname === "/drive/v3/files/file-9"),
      ).toBe(true);
    });

    it("rejects a file that isn't an Excalidraw scene", async () => {
      mockDrive((call) =>
        call.url.searchParams.get("alt") === "media"
          ? new Response("not a scene", { status: 200 })
          : json({ name: "x.excalidraw" }),
      );
      await expect(drive().download("file-9")).rejects.toThrow();
    });
  });

  describe("version and trash", () => {
    it("reports a missing or trashed file as gone", async () => {
      mockDrive(() => notFound());
      expect(await drive().getVersion("gone")).toBeNull();

      mockDrive(() => json({ version: "4", trashed: true }));
      expect(await drive().getVersion("trashed")).toBeNull();

      mockDrive(() => json({ version: "4", trashed: false }));
      expect(await drive().getVersion("here")).toBe("4");
    });

    it("moves files to the trash rather than deleting them", async () => {
      const calls = mockDrive(() => json({ id: "file-1" }));
      await drive().trash("file-1");
      expect(calls[0].method).toBe("PATCH");
      expect(calls[0].url.pathname).toBe("/drive/v3/files/file-1");
      expect(JSON.parse(calls[0].body)).toEqual({ trashed: true });
    });
  });
});
