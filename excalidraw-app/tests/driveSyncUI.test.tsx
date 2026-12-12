import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@excalidraw/excalidraw/tests/test-utils";
import { vi } from "vitest";

import ExcalidrawApp from "../App";
import { initDriveConnection } from "../drive/driveConnection";
import { DRIVE_SCOPE } from "../drive/googleAuth";

vi.mock("../../excalidraw-app/data/firebase.ts", () => ({
  loadFromFirebase: async () => null,
  saveToFirebase: () => {},
  isSavedToFirebase: () => true,
  loadFilesFromFirebase: async () => ({ loadedFiles: [], erroredFiles: [] }),
  saveFilesToFirebase: async () => ({
    savedFiles: new Map(),
    erroredFiles: new Map(),
  }),
}));

vi.mock("socket.io-client", () => ({
  default: () => ({
    close: () => {},
    on: () => {},
    once: () => {},
    off: () => {},
    emit: () => {},
  }),
}));

const openMenu = () => {
  if (!screen.queryByTestId("scene-switcher-new")) {
    fireEvent.click(screen.getByTestId("scene-switcher-trigger"));
  }
};

describe("Google Drive menu", () => {
  let requests: unknown[];

  beforeEach(async () => {
    vi.stubEnv("VITE_APP_GOOGLE_CLIENT_ID", "test.apps.googleusercontent.com");
    localStorage.clear();
    requests = [];
    (window as any).google = {
      accounts: {
        oauth2: {
          initTokenClient: (config: any) => ({
            requestAccessToken: (override: unknown) => {
              requests.push(override);
              queueMicrotask(() =>
                config.callback({
                  access_token: "token-1",
                  expires_in: 3599,
                  scope: DRIVE_SCOPE,
                }),
              );
            },
          }),
          hasGrantedAllScopes: () => true,
          revoke: (_token: string, done: () => void) => done(),
        },
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              user: {
                emailAddress: "jonas@example.com",
                displayName: "Jonas",
                permissionId: "perm-1",
              },
            }),
            { status: 200 },
          ),
      ),
    );
    initDriveConnection();
    await render(<ExcalidrawApp />);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    delete (window as any).google;
  });

  it("offers to connect, and connects from the click", async () => {
    openMenu();
    fireEvent.click(screen.getByTestId("drive-connect"));

    // the popup was requested straight from the click
    expect(requests).toHaveLength(1);
    expect(screen.queryByTestId("drive-attention")).toBeNull();

    openMenu();
    await waitFor(() => {
      expect(screen.getByTestId("drive-status").textContent).toContain(
        "jonas@example.com",
      );
    });
  });

  it("disconnects back to the connect option", async () => {
    openMenu();
    fireEvent.click(screen.getByTestId("drive-connect"));
    openMenu();
    await waitFor(() => screen.getByTestId("drive-disconnect"));

    fireEvent.click(screen.getByTestId("drive-disconnect"));
    openMenu();

    await waitFor(() => {
      expect(screen.getByTestId("drive-connect")).toBeTruthy();
    });
  });

  it("shows Reconnect for a remembered account after a reload", async () => {
    openMenu();
    fireEvent.click(screen.getByTestId("drive-connect"));
    openMenu();
    await waitFor(() => screen.getByTestId("drive-status"));

    initDriveConnection(); // as after a reload

    await waitFor(() => {
      expect(screen.getByTestId("drive-reconnect")).toBeTruthy();
    });
    expect(screen.getByText("jonas@example.com")).toBeTruthy();
    // and the scenes button stands out until the user reconnects
    expect(screen.getByTestId("drive-attention")).toBeTruthy();
    expect(screen.getByTestId("scene-switcher-trigger").className).toContain(
      "SceneSwitcher__trigger--attention-warning",
    );
  });

  it("hides Drive entirely when no client ID is configured", async () => {
    vi.stubEnv("VITE_APP_GOOGLE_CLIENT_ID", "");
    openMenu();
    fireEvent.click(screen.getByTestId("scene-switcher-trigger"));
    openMenu();

    expect(screen.queryByTestId("drive-connect")).toBeNull();
  });
});
