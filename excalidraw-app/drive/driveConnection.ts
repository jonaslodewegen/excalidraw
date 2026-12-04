/**
 * Whether this browser is connected to Google Drive, and as whom.
 *
 * The account is remembered across reloads, so a returning user only needs to
 * reconnect. The access token is never stored: it lives in memory until it
 * expires or the page reloads.
 */

import { appJotaiStore, atom } from "../app-jotai";

import { getDriveUser } from "./driveClient";
import {
  getGoogleClientId,
  getLoadedGoogleIdentity,
  loadGoogleIdentity,
  requestAccessToken,
  revokeAccessToken,
} from "./googleAuth";

import type { DriveUser } from "./driveClient";
import type { AccessToken } from "./googleAuth";

export type DriveAccount = DriveUser;

export type DriveConnection =
  | { status: "disconnected" }
  | { status: "connecting"; account: DriveAccount | null }
  | { status: "connected"; account: DriveAccount; expiresAt: number }
  | { status: "needsReconnect"; account: DriveAccount };

export const driveConnectionAtom = atom<DriveConnection>({
  status: "disconnected",
});

const ACCOUNT_KEY = "excalidraw-drive-account";

/** Treat tokens as expired a little early, so requests don't race the expiry */
const TOKEN_EXPIRY_MARGIN = 60 * 1000;

let token: AccessToken | null = null;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;

export const isDriveSyncAvailable = () => !!getGoogleClientId();

const setConnection = (connection: DriveConnection) =>
  appJotaiStore.set(driveConnectionAtom, connection);

const readAccount = (): DriveAccount | null => {
  try {
    const stored = localStorage.getItem(ACCOUNT_KEY);
    const account = stored ? JSON.parse(stored) : null;
    return account?.permissionId && account?.email ? account : null;
  } catch {
    return null;
  }
};

const saveAccount = (account: DriveAccount) => {
  try {
    localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
  } catch (error: any) {
    console.error(error);
  }
};

const clearAccount = () => {
  try {
    localStorage.removeItem(ACCOUNT_KEY);
  } catch (error: any) {
    console.error(error);
  }
};

const clearToken = () => {
  token = null;
  if (expiryTimer) {
    clearTimeout(expiryTimer);
    expiryTimer = null;
  }
};

const setDisconnectedOrNeedsReconnect = () => {
  const account = readAccount();
  setConnection(
    account
      ? { status: "needsReconnect", account }
      : { status: "disconnected" },
  );
};

const applyToken = (accessToken: AccessToken, account: DriveAccount) => {
  clearToken();
  token = accessToken;
  expiryTimer = setTimeout(() => {
    clearToken();
    setDisconnectedOrNeedsReconnect();
  }, Math.max(0, accessToken.expiresAt - TOKEN_EXPIRY_MARGIN - Date.now()));
  setConnection({
    status: "connected",
    account,
    expiresAt: accessToken.expiresAt,
  });
};

let isInitialized = false;

/** Sets the state from storage, as on page load. Never contacts Google. */
export const initDriveConnection = () => {
  isInitialized = true;
  clearToken();
  setDisconnectedOrNeedsReconnect();
};

/**
 * Initializes once per page load. Components can remount, e.g. when the window
 * changes size, and must not throw away the in-memory token when they do.
 */
export const ensureDriveConnectionInitialized = () => {
  if (!isInitialized) {
    initDriveConnection();
  }
};

export const getDriveAccessToken = (): string | null =>
  token && Date.now() < token.expiresAt - TOKEN_EXPIRY_MARGIN
    ? token.accessToken
    : null;

/** The linked account, whether or not it currently has a valid token */
export const getDriveAccount = (): DriveAccount | null => readAccount();

/** Drops a token Drive rejected, so the user is asked to reconnect */
export const invalidateDriveToken = () => {
  clearToken();
  setDisconnectedOrNeedsReconnect();
};

/** Loads Google's script ahead of a likely reconnect, to keep the popup fast */
export const preloadGoogleIdentity = () => {
  if (readAccount()) {
    loadGoogleIdentity().catch(() => {});
  }
};

/** Call from a click handler, as it opens Google's sign-in popup */
export const connectDrive = async (): Promise<void> => {
  if (readAccount()) {
    return reconnectDrive();
  }
  setConnection({ status: "connecting", account: null });
  try {
    const oauth = getLoadedGoogleIdentity() ?? (await loadGoogleIdentity());
    const accessToken = await requestAccessToken(oauth);
    const user = await getDriveUser(accessToken.accessToken);
    saveAccount(user);
    applyToken(accessToken, user);
  } catch (error) {
    clearToken();
    setDisconnectedOrNeedsReconnect();
    throw error;
  }
};

/**
 * Gets a new token for the remembered account. Google skips the account picker,
 * and the popup may close on its own.
 */
export const reconnectDrive = async (): Promise<void> => {
  const account = readAccount();
  if (!account) {
    return connectDrive();
  }
  setConnection({ status: "connecting", account });
  try {
    const oauth = getLoadedGoogleIdentity() ?? (await loadGoogleIdentity());
    const accessToken = await requestAccessToken(oauth, {
      prompt: "",
      loginHint: account.email,
    });
    const user = await getDriveUser(accessToken.accessToken);
    if (user.permissionId !== account.permissionId) {
      // Syncing another account's Drive into these scenes, or the reverse,
      // would mix two people's data.
      await revokeAccessToken(accessToken.accessToken);
      throw new Error(
        `You signed in as ${user.email}, but Drive sync here is linked to ${account.email}. To switch accounts, disconnect Google Drive first.`,
      );
    }
    saveAccount(user);
    applyToken(accessToken, user);
  } catch (error) {
    clearToken();
    setDisconnectedOrNeedsReconnect();
    throw error;
  }
};

/** Stops syncing. Scenes stay both in this browser and in Drive. */
export const disconnectDrive = async () => {
  const accessToken = token?.accessToken;
  clearToken();
  clearAccount();
  setConnection({ status: "disconnected" });
  if (accessToken) {
    await revokeAccessToken(accessToken).catch(() => {});
  }
};
