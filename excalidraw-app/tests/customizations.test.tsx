// Behavior this fork changes on purpose. These tests keep upstream merges from
// quietly undoing it.

import { render, screen } from "@excalidraw/excalidraw/tests/test-utils";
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

describe("fork customizations", () => {
  it("doesn't show the Excalidraw+ promo button", async () => {
    await render(<ExcalidrawApp />);

    // the rest of the top-right area still renders
    expect(screen.getByTestId("scene-switcher-trigger")).toBeTruthy();
    expect(promoBanner).not.toHaveBeenCalled();
  });
});
