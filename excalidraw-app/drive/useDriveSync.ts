import { useEffect, useRef } from "react";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import {
  ensureDriveConnectionInitialized,
  isDriveSyncAvailable,
} from "./driveConnection";
import { startDriveSync } from "./driveSync";

/**
 * Runs Drive sync for the app's lifetime, on every screen size, as the scenes
 * menu that controls it may not be shown.
 */
export const useDriveSync = (
  excalidrawAPI: ExcalidrawImperativeAPI | null,
  isCollaborating: () => boolean,
) => {
  const isCollaboratingRef = useRef(isCollaborating);
  isCollaboratingRef.current = isCollaborating;

  useEffect(() => {
    if (!excalidrawAPI || !isDriveSyncAvailable()) {
      return;
    }
    ensureDriveConnectionInitialized();
    return startDriveSync({
      api: excalidrawAPI,
      isCollaborating: () => isCollaboratingRef.current(),
    });
  }, [excalidrawAPI]);
};
