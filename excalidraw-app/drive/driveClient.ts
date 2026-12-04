/** Thin wrapper over the Google Drive v3 REST API */

const API_URL = "https://www.googleapis.com/drive/v3";
const UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files";

const FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";

/** Google recommends resumable uploads above this size */
const MULTIPART_LIMIT = 5 * 1024 * 1024;

/**
 * Hidden properties that mark this app's files, so they're found wherever they
 * are and whatever they're called. With the `drive.file` scope the app can only
 * see files it created anyway.
 */
export const SCENE_PROPERTY = { key: "excalidrawApp", value: "scene" };
export const SCENE_ID_PROPERTY = "excalidrawSceneId";
export const FOLDER_PROPERTY = { key: "excalidrawFolder", value: "scenes" };

export class DriveError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "DriveError";
  }
}

const request = async (
  accessToken: string,
  url: string,
  init: RequestInit = {},
) => {
  const response = await fetch(url, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) {
    let message: string | undefined;
    try {
      message = (await response.json())?.error?.message;
    } catch {
      // not JSON
    }
    throw new DriveError(
      message || `Google Drive request failed (${response.status})`,
      response.status,
    );
  }
  return response;
};

const query = (params: Record<string, string | number>) =>
  new URLSearchParams(
    Object.entries(params).map(([key, value]) => [key, String(value)]),
  ).toString();

const hasProperty = ({ key, value }: { key: string; value: string }) =>
  `appProperties has { key='${key}' and value='${value}' }`;

export type DriveUser = {
  email: string;
  displayName: string;
  /** Stable ID for the Google account, unlike the email address */
  permissionId: string;
};

export const getDriveUser = async (accessToken: string): Promise<DriveUser> => {
  const response = await request(
    accessToken,
    `${API_URL}/about?${query({
      fields: "user(displayName,emailAddress,permissionId)",
    })}`,
  );
  const { user } = await response.json();
  return {
    email: user.emailAddress,
    displayName: user.displayName ?? "",
    permissionId: user.permissionId,
  };
};

/** File metadata, or null if the file doesn't exist or can't be seen */
export const getFileMetadata = async <T = Record<string, unknown>>(
  accessToken: string,
  fileId: string,
  fields: string,
): Promise<T | null> => {
  try {
    const response = await request(
      accessToken,
      `${API_URL}/files/${encodeURIComponent(fileId)}?${query({ fields })}`,
    );
    return await response.json();
  } catch (error) {
    if (error instanceof DriveError && error.status === 404) {
      return null;
    }
    throw error;
  }
};

export const findSceneFolder = async (
  accessToken: string,
): Promise<string | null> => {
  const response = await request(
    accessToken,
    `${API_URL}/files?${query({
      q: `mimeType='${FOLDER_MIME_TYPE}' and ${hasProperty(
        FOLDER_PROPERTY,
      )} and trashed=false`,
      fields: "files(id)",
      spaces: "drive",
      pageSize: 10,
    })}`,
  );
  const { files } = await response.json();
  return files?.[0]?.id ?? null;
};

export const createSceneFolder = async (
  accessToken: string,
): Promise<string> => {
  const response = await request(
    accessToken,
    `${API_URL}/files?${query({ fields: "id" })}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Excalidraw",
        mimeType: FOLDER_MIME_TYPE,
        appProperties: { [FOLDER_PROPERTY.key]: FOLDER_PROPERTY.value },
      }),
    },
  );
  return (await response.json()).id;
};

export type DriveSceneFile = {
  id: string;
  name: string;
  version: string;
  modifiedTime: string;
  appProperties?: Record<string, string>;
};

export const listSceneFiles = async (
  accessToken: string,
): Promise<DriveSceneFile[]> => {
  const files: DriveSceneFile[] = [];
  let pageToken: string | undefined;
  do {
    const response = await request(
      accessToken,
      `${API_URL}/files?${query({
        q: `${hasProperty(SCENE_PROPERTY)} and trashed=false`,
        fields:
          "nextPageToken,files(id,name,version,modifiedTime,appProperties)",
        spaces: "drive",
        pageSize: 1000,
        ...(pageToken && { pageToken }),
      })}`,
    );
    const page = await response.json();
    files.push(...(page.files ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return files;
};

export const downloadFile = async (
  accessToken: string,
  fileId: string,
): Promise<string> => {
  const response = await request(
    accessToken,
    `${API_URL}/files/${encodeURIComponent(fileId)}?${query({ alt: "media" })}`,
  );
  return response.text();
};

export type UploadedFile = {
  id: string;
  version: string;
  modifiedTime: string;
};

const UPLOAD_FIELDS = "id,version,modifiedTime";

/** Creates a file (no fileId) or replaces one's content and metadata */
export const uploadFile = async (
  accessToken: string,
  {
    fileId,
    metadata,
    content,
    mimeType,
  }: {
    fileId: string | null;
    metadata: Record<string, unknown>;
    content: string;
    mimeType: string;
  },
): Promise<UploadedFile> => {
  const method = fileId ? "PATCH" : "POST";
  const url = fileId
    ? `${UPLOAD_URL}/${encodeURIComponent(fileId)}`
    : UPLOAD_URL;
  const body = new Blob([content], { type: mimeType });

  if (body.size <= MULTIPART_LIMIT) {
    const boundary = `excalidraw-${Math.random().toString(36).slice(2)}`;
    const multipart = new Blob(
      [
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
        JSON.stringify(metadata),
        `\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
        body,
        `\r\n--${boundary}--`,
      ],
      { type: `multipart/related; boundary=${boundary}` },
    );
    const response = await request(
      accessToken,
      `${url}?${query({ uploadType: "multipart", fields: UPLOAD_FIELDS })}`,
      {
        method,
        headers: {
          "Content-Type": `multipart/related; boundary=${boundary}`,
        },
        body: multipart,
      },
    );
    return response.json();
  }

  // Larger files, e.g. scenes with images: start a resumable session, then
  // send the content to the session URL Drive returns.
  const session = await request(
    accessToken,
    `${url}?${query({ uploadType: "resumable", fields: UPLOAD_FIELDS })}`,
    {
      method,
      headers: {
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": mimeType,
        "X-Upload-Content-Length": String(body.size),
      },
      body: JSON.stringify(metadata),
    },
  );
  const sessionUrl = session.headers.get("Location");
  if (!sessionUrl) {
    throw new DriveError("Google Drive didn't start the upload", 500);
  }
  const response = await request(accessToken, sessionUrl, {
    method: "PUT",
    headers: { "Content-Type": mimeType },
    body,
  });
  return response.json();
};

/** Moves a file to the Drive trash, where it can be restored for 30 days */
export const trashFile = async (accessToken: string, fileId: string) => {
  await request(
    accessToken,
    `${API_URL}/files/${encodeURIComponent(fileId)}?${query({ fields: "id" })}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trashed: true }),
    },
  );
};
