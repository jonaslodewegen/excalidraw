/**
 * Settings this fork turns on by default, applied once per browser. After that
 * the user's own choice is kept, as the setting is saved with the app state.
 */

import type { AppState } from "@excalidraw/excalidraw/types";

import type { importFromLocalStorage } from "../data/localStorage";

const APPLIED_KEY = "excalidraw-feature-defaults-applied";

type SavedAppState = ReturnType<typeof importFromLocalStorage>["appState"];

export const applyFeatureDefaults = (
  appState: SavedAppState,
): SavedAppState | Partial<AppState> => {
  try {
    if (localStorage.getItem(APPLIED_KEY)) {
      return appState;
    }
    localStorage.setItem(APPLIED_KEY, "1");
  } catch {
    // storage unavailable: still use the default for this visit
  }
  // alignment and same-size guides while moving, resizing and drawing
  return { ...appState, objectsSnapModeEnabled: true };
};
