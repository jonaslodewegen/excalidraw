// Behavior this fork changes on purpose. These tests keep upstream merges from
// quietly undoing it.

import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import {
  act,
  fireEvent,
  render,
  screen,
} from "@excalidraw/excalidraw/tests/test-utils";
import { vi } from "vitest";

import ExcalidrawApp from "../App";

const { promoBanner } = vi.hoisted(() => ({ promoBanner: vi.fn(() => null) }));

vi.mock("../components/ExcalidrawPlusPromoBanner", () => ({
  ExcalidrawPlusPromoBanner: promoBanner,
}));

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

const { h } = window;

describe("fork customizations", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe("alignment and same-size guides", () => {
    it("are on for a first-time visitor", async () => {
      await render(<ExcalidrawApp />);
      expect(h.state.objectsSnapModeEnabled).toBe(true);
    });

    it("stay off after a reload once the user turns them off", async () => {
      const { unmount } = await render(<ExcalidrawApp />);
      act(() => API.setAppState({ objectsSnapModeEnabled: false }));
      // saving is debounced; leaving the window saves straight away
      window.dispatchEvent(new Event("blur"));
      unmount();

      await render(<ExcalidrawApp />);

      expect(h.state.objectsSnapModeEnabled).toBe(false);
    });
  });

  it("doesn't show the Excalidraw+ promo button", async () => {
    await render(<ExcalidrawApp />);

    // the rest of the top-right area still renders
    expect(screen.getByTestId("scene-switcher-trigger")).toBeTruthy();
    expect(promoBanner).not.toHaveBeenCalled();
  });

  it("has no Excalidraw+ links or sign-up prompts", async () => {
    await render(<ExcalidrawApp />);

    const PLUS = /Excalidraw\+|Sign up|Sign in/i;
    const expectNoPlus = (where: string) => {
      const found = document.body.textContent?.match(PLUS)?.[0] ?? null;
      expect({ where, found }).toEqual({ where, found: null });
    };

    // the welcome screen shows on an empty canvas
    expectNoPlus("welcome screen");

    fireEvent.click(screen.getByTestId("main-menu-trigger"));
    expect(screen.getByTestId("dropdown-menu")).toBeTruthy();
    expectNoPlus("main menu");
    fireEvent.click(screen.getByTestId("main-menu-trigger"));

    act(() => API.setAppState({ openDialog: { name: "commandPalette" } }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expectNoPlus("command palette");

    act(() => API.setAppState({ openDialog: { name: "jsonExport" } }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expectNoPlus("export dialog");
    act(() => API.setAppState({ openDialog: null }));

    // these tabs held only Excalidraw+ ads
    for (const tab of ["comments", "presentation"]) {
      act(() =>
        API.setAppState({ openSidebar: { name: "default", tab } as any }),
      );
      expectNoPlus(`sidebar ${tab} tab`);
    }
  });
});
