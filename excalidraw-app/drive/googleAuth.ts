/**
 * Google sign-in for Drive sync, using Google's browser token flow. With no
 * backend there are no refresh tokens: each access token is short-lived, and a
 * new one needs a user action, such as clicking Reconnect.
 *
 * Google's script is loaded only when someone chooses to connect, so visitors
 * who never use Drive sync never contact Google.
 */

/** Only files this app created, or the user opened with it */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

const SCRIPT_URL = "https://accounts.google.com/gsi/client";

export const getGoogleClientId = (): string | null =>
  import.meta.env.VITE_APP_GOOGLE_CLIENT_ID?.trim() || null;

type TokenResponse = {
  access_token: string;
  expires_in: number | string;
  scope: string;
  error?: string;
  error_description?: string;
};

type TokenClient = {
  requestAccessToken: (override?: {
    prompt?: string;
    login_hint?: string;
  }) => void;
};

export type GoogleOAuth = {
  initTokenClient: (config: {
    client_id: string;
    scope: string;
    callback: (response: TokenResponse) => void;
    error_callback?: (error: { type: string }) => void;
  }) => TokenClient;
  hasGrantedAllScopes: (response: TokenResponse, scope: string) => boolean;
  revoke: (accessToken: string, done: () => void) => void;
};

export type AccessToken = {
  accessToken: string;
  /** Epoch milliseconds */
  expiresAt: number;
};

const getOAuth = (): GoogleOAuth | undefined =>
  (window as any).google?.accounts?.oauth2;

/**
 * Google's library if it's already loaded. Using it directly, rather than
 * awaiting `loadGoogleIdentity`, opens the popup within the click itself, which
 * stricter browsers such as Safari require.
 */
export const getLoadedGoogleIdentity = (): GoogleOAuth | null =>
  getOAuth() ?? null;

let scriptPromise: Promise<GoogleOAuth> | null = null;

export const loadGoogleIdentity = (): Promise<GoogleOAuth> => {
  const loaded = getOAuth();
  if (loaded) {
    return Promise.resolve(loaded);
  }
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const fail = () => {
        scriptPromise = null;
        reject(
          new Error(
            "Couldn't load Google sign-in. Check your connection and try again.",
          ),
        );
      };
      const script = document.createElement("script");
      script.src = SCRIPT_URL;
      script.async = true;
      script.onload = () => {
        const oauth = getOAuth();
        if (oauth) {
          resolve(oauth);
        } else {
          fail();
        }
      };
      script.onerror = fail;
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
};

const POPUP_ERRORS: Record<string, string> = {
  popup_failed_to_open:
    "The Google sign-in window was blocked. Please try again, and allow pop-ups for this site if it keeps happening.",
  popup_closed: "Google sign-in was cancelled.",
};

// Google's token client takes its callback once, at creation, so requests are
// routed through whichever one is pending.
let tokenClient: TokenClient | null = null;
let tokenClientOAuth: GoogleOAuth | null = null;
let tokenClientId: string | null = null;
let pendingRequest: {
  resolve: (token: AccessToken) => void;
  reject: (error: Error) => void;
} | null = null;

const settle = () => {
  const request = pendingRequest;
  pendingRequest = null;
  return request;
};

const getTokenClient = (oauth: GoogleOAuth, clientId: string) => {
  if (
    !tokenClient ||
    tokenClientOAuth !== oauth ||
    tokenClientId !== clientId
  ) {
    tokenClient = oauth.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      callback: (response) => {
        const request = settle();
        if (!request) {
          return;
        }
        if (response.error) {
          request.reject(
            new Error(response.error_description || response.error),
          );
        } else if (!oauth.hasGrantedAllScopes(response, DRIVE_SCOPE)) {
          oauth.revoke(response.access_token, () => {});
          request.reject(
            new Error(
              "Google Drive access wasn't granted. To sync, connect again and allow access to Drive.",
            ),
          );
        } else {
          request.resolve({
            accessToken: response.access_token,
            expiresAt: Date.now() + Number(response.expires_in) * 1000,
          });
        }
      },
      error_callback: (error) => {
        settle()?.reject(
          new Error(POPUP_ERRORS[error.type] ?? "Google sign-in failed."),
        );
      },
    });
    tokenClientOAuth = oauth;
    tokenClientId = clientId;
  }
  return tokenClient;
};

/**
 * Opens Google's sign-in popup. Call from a click handler: browsers block
 * popups that don't follow a user action.
 */
export const requestAccessToken = (
  oauth: GoogleOAuth,
  options: { prompt?: string; loginHint?: string } = {},
): Promise<AccessToken> =>
  new Promise((resolve, reject) => {
    const clientId = getGoogleClientId();
    if (!clientId) {
      reject(new Error("Google Drive sync isn't configured."));
      return;
    }
    const client = getTokenClient(oauth, clientId);
    settle()?.reject(new Error("Superseded by a newer sign-in request."));
    pendingRequest = { resolve, reject };
    client.requestAccessToken({
      ...(options.prompt !== undefined && { prompt: options.prompt }),
      ...(options.loginHint && { login_hint: options.loginHint }),
    });
  });

/** Best effort: the token expires soon anyway */
export const revokeAccessToken = (accessToken: string) =>
  new Promise<void>((resolve) => {
    const oauth = getOAuth();
    if (!oauth) {
      resolve();
      return;
    }
    oauth.revoke(accessToken, () => resolve());
  });
