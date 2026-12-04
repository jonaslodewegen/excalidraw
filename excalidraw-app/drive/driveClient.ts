/** Thin wrapper over the Google Drive v3 REST API */

const API_URL = "https://www.googleapis.com/drive/v3";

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

export type DriveUser = {
  email: string;
  displayName: string;
  /** Stable ID for the Google account, unlike the email address */
  permissionId: string;
};

export const getDriveUser = async (accessToken: string): Promise<DriveUser> => {
  const fields = encodeURIComponent(
    "user(displayName,emailAddress,permissionId)",
  );
  const response = await request(
    accessToken,
    `${API_URL}/about?fields=${fields}`,
  );
  const { user } = await response.json();
  return {
    email: user.emailAddress,
    displayName: user.displayName ?? "",
    permissionId: user.permissionId,
  };
};
