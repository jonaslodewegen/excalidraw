import { vi } from "vitest";

import { appJotaiStore } from "../app-jotai";
import {
  connectDrive,
  disconnectDrive,
  driveConnectionAtom,
  getDriveAccessToken,
  initDriveConnection,
  isDriveSyncAvailable,
  reconnectDrive,
} from "../drive/driveConnection";
import { DRIVE_SCOPE } from "../drive/googleAuth";

const CLIENT_ID = "test-client.apps.googleusercontent.com";
const ACCOUNT_KEY = "excalidraw-drive-account";

type TokenResponse = Record<string, unknown>;

/** A stand-in for Google's sign-in library that answers each token request */
const installFakeGoogle = () => {
  const fake = {
    initConfig: null as any,
    requests: [] as any[],
    nextResponse: null as
      | { type: "token"; value: TokenResponse }
      | { type: "error"; value: { type: string } }
      | null,
    revoked: [] as string[],
    grantedScopes: true,
  };

  (window as any).google = {
    accounts: {
      oauth2: {
        initTokenClient: (config: any) => {
          fake.initConfig = config;
          return {
            requestAccessToken: (override: any) => {
              fake.requests.push(override ?? {});
              const response = fake.nextResponse;
              queueMicrotask(() => {
                if (response?.type === "token") {
                  config.callback(response.value);
                } else if (response?.type === "error") {
                  config.error_callback?.(response.value);
                }
              });
            },
          };
        },
        hasGrantedAllScopes: () => fake.grantedScopes,
        revoke: (token: string, done: () => void) => {
          fake.revoked.push(token);
          done();
        },
      },
    },
  };

  return fake;
};

const token = (accessToken = "token-1", expiresIn = 3599) => ({
  type: "token" as const,
  value: {
    access_token: accessToken,
    expires_in: expiresIn,
    scope: DRIVE_SCOPE,
  },
});

const aboutResponse = (email = "jonas@example.com", permissionId = "perm-1") =>
  new Response(
    JSON.stringify({
      user: { emailAddress: email, displayName: "Jonas", permissionId },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );

const status = () => appJotaiStore.get(driveConnectionAtom);

describe("Google Drive connection", () => {
  let fake: ReturnType<typeof installFakeGoogle>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useRealTimers();
    vi.stubEnv("VITE_APP_GOOGLE_CLIENT_ID", CLIENT_ID);
    localStorage.clear();
    fake = installFakeGoogle();
    fetchMock = vi.fn(async () => aboutResponse());
    vi.stubGlobal("fetch", fetchMock);
    initDriveConnection();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    delete (window as any).google;
  });

  it("is unavailable without a client ID", () => {
    vi.stubEnv("VITE_APP_GOOGLE_CLIENT_ID", "");
    expect(isDriveSyncAvailable()).toBe(false);
  });

  it("starts disconnected and makes no requests", () => {
    expect(status()).toEqual({ status: "disconnected" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("connects: asks only for the drive.file scope and remembers the account", async () => {
    fake.nextResponse = token();

    await connectDrive();

    expect(fake.initConfig.client_id).toBe(CLIENT_ID);
    expect(fake.initConfig.scope).toBe(DRIVE_SCOPE);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/drive/v3/about"),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer token-1" }),
      }),
    );
    expect(status()).toMatchObject({
      status: "connected",
      account: { email: "jonas@example.com", permissionId: "perm-1" },
    });
    expect(getDriveAccessToken()).toBe("token-1");
    expect(JSON.parse(localStorage.getItem(ACCOUNT_KEY)!)).toMatchObject({
      email: "jonas@example.com",
      permissionId: "perm-1",
    });
  });

  it("never stores the access token", async () => {
    fake.nextResponse = token("secret-token");
    await connectDrive();

    const everything = Object.keys(localStorage)
      .map((key) => localStorage.getItem(key))
      .join("\n");
    expect(everything).not.toContain("secret-token");
  });

  it("fails cleanly when the user doesn't grant Drive access", async () => {
    fake.nextResponse = token();
    fake.grantedScopes = false;

    await expect(connectDrive()).rejects.toThrow(/Drive access/);
    expect(status()).toEqual({ status: "disconnected" });
    expect(getDriveAccessToken()).toBeNull();
    expect(localStorage.getItem(ACCOUNT_KEY)).toBeNull();
  });

  it("returns to disconnected when the sign-in popup is closed", async () => {
    fake.nextResponse = { type: "error", value: { type: "popup_closed" } };

    await expect(connectDrive()).rejects.toThrow();
    expect(status()).toEqual({ status: "disconnected" });
  });

  it("asks to reconnect after a reload, without contacting Google", () => {
    localStorage.setItem(
      ACCOUNT_KEY,
      JSON.stringify({
        email: "jonas@example.com",
        displayName: "Jonas",
        permissionId: "perm-1",
      }),
    );

    initDriveConnection();

    expect(status()).toMatchObject({
      status: "needsReconnect",
      account: { email: "jonas@example.com" },
    });
    expect(fake.requests).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reconnects without the account picker, using the remembered account", async () => {
    fake.nextResponse = token();
    await connectDrive();
    initDriveConnection(); // as after a reload

    fake.nextResponse = token("token-2");
    await reconnectDrive();

    expect(fake.requests.at(-1)).toMatchObject({
      prompt: "",
      login_hint: "jonas@example.com",
    });
    expect(status()).toMatchObject({ status: "connected" });
    expect(getDriveAccessToken()).toBe("token-2");
  });

  it("refuses a different Google account on reconnect", async () => {
    fake.nextResponse = token();
    await connectDrive();
    initDriveConnection();

    fake.nextResponse = token("other-token");
    fetchMock.mockImplementationOnce(async () =>
      aboutResponse("other@example.com", "perm-2"),
    );

    await expect(reconnectDrive()).rejects.toThrow(/other@example.com/);
    expect(status()).toMatchObject({
      status: "needsReconnect",
      account: { email: "jonas@example.com" },
    });
    expect(getDriveAccessToken()).toBeNull();
    expect(fake.revoked).toContain("other-token");
  });

  it("asks to reconnect once the token expires", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    fake.nextResponse = token("token-1", 3600);
    await connectDrive();
    expect(status()).toMatchObject({ status: "connected" });

    // tokens are treated as expired a minute early, so requests don't race it
    vi.advanceTimersByTime(3600 * 1000 - 60 * 1000 + 1);

    expect(status()).toMatchObject({ status: "needsReconnect" });
    expect(getDriveAccessToken()).toBeNull();
  });

  it("disconnects: revokes access and forgets the account", async () => {
    fake.nextResponse = token();
    await connectDrive();

    await disconnectDrive();

    expect(fake.revoked).toEqual(["token-1"]);
    expect(status()).toEqual({ status: "disconnected" });
    expect(getDriveAccessToken()).toBeNull();
    expect(localStorage.getItem(ACCOUNT_KEY)).toBeNull();
  });

  it("can disconnect while waiting to reconnect, with no token to revoke", async () => {
    fake.nextResponse = token();
    await connectDrive();
    initDriveConnection();

    await disconnectDrive();

    expect(status()).toEqual({ status: "disconnected" });
    expect(localStorage.getItem(ACCOUNT_KEY)).toBeNull();
  });
});
