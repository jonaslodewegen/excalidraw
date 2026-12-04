// Merged into the app's ImportMetaEnv (excalidraw-app/vite-env.d.ts), kept here
// so upstream changes to that file don't conflict with this fork's additions.
interface ImportMetaEnv {
  /** OAuth client ID for Google Drive sync. Drive sync is hidden when unset. */
  readonly VITE_APP_GOOGLE_CLIENT_ID?: string;
}
