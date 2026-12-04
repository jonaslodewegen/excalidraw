import DropdownMenu from "@excalidraw/excalidraw/components/dropdownMenu/DropdownMenu";

import { useAtomValue } from "../app-jotai";

import {
  connectDrive,
  disconnectDrive,
  driveConnectionAtom,
  isDriveSyncAvailable,
  reconnectDrive,
} from "./driveConnection";
import { driveSyncStatusAtom, syncDriveNow } from "./driveSync";

const formatTime = (epochMs: number) =>
  new Date(epochMs).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });

/** What needs the user's attention, if anything, for the scenes button */
export const useDriveAttention = (): {
  level: "warning" | "error";
  message: string;
} | null => {
  const connection = useAtomValue(driveConnectionAtom);
  const status = useAtomValue(driveSyncStatusAtom);
  if (!isDriveSyncAvailable()) {
    return null;
  }
  if (connection.status === "needsReconnect") {
    return {
      level: "warning",
      message: "Google Drive sync is paused. Reconnect to continue.",
    };
  }
  if (connection.status === "connected" && status.phase === "error") {
    return { level: "error", message: status.error ?? "Drive sync failed." };
  }
  return null;
};

export const DriveAttentionDot = () => {
  const attention = useDriveAttention();
  if (!attention) {
    return null;
  }
  return (
    <span
      className={`SceneSwitcher__driveDot SceneSwitcher__driveDot--${attention.level}`}
      data-testid="drive-attention"
      title={attention.message}
      aria-label={attention.message}
    />
  );
};

/**
 * Google Drive entries for the scenes menu. Connect and Reconnect must start
 * their work straight from the click, as browsers block popups otherwise.
 */
export const DriveMenuItems = ({
  run,
}: {
  run: (operation: () => Promise<unknown>) => void;
}) => {
  const connection = useAtomValue(driveConnectionAtom);
  const status = useAtomValue(driveSyncStatusAtom);

  if (!isDriveSyncAvailable()) {
    return null;
  }

  const statusText =
    status.phase === "syncing"
      ? "Syncing with Google Drive…"
      : status.phase === "error"
      ? status.error ?? "Drive sync failed."
      : status.lastSyncedAt
      ? `Synced with Google Drive at ${formatTime(status.lastSyncedAt)}`
      : "Connected to Google Drive";

  return (
    <>
      <DropdownMenu.Separator />
      {connection.status === "disconnected" && (
        <DropdownMenu.Item
          data-testid="drive-connect"
          title="Back up your scenes to Google Drive and sync them between devices"
          onSelect={() => run(connectDrive)}
        >
          Connect Google Drive
        </DropdownMenu.Item>
      )}

      {connection.status === "connecting" && (
        <DropdownMenu.ItemCustom className="SceneSwitcher__driveStatus">
          Connecting to Google Drive…
        </DropdownMenu.ItemCustom>
      )}

      {connection.status === "connected" && (
        <>
          <DropdownMenu.ItemCustom
            className={`SceneSwitcher__driveStatus ${
              status.phase === "error"
                ? "SceneSwitcher__driveStatus--error"
                : ""
            }`}
            data-testid="drive-status"
            title={`Access valid until ${formatTime(connection.expiresAt)}`}
          >
            <span>{statusText}</span>
            <span className="SceneSwitcher__driveAccount">
              {connection.account.email}
            </span>
          </DropdownMenu.ItemCustom>
          <DropdownMenu.Item
            data-testid="drive-sync-now"
            disabled={status.phase === "syncing"}
            onSelect={() => run(syncDriveNow)}
          >
            Sync now
          </DropdownMenu.Item>
        </>
      )}

      {connection.status === "needsReconnect" && (
        <>
          <DropdownMenu.ItemCustom className="SceneSwitcher__driveStatus">
            <span>Sync paused until you reconnect</span>
            <span className="SceneSwitcher__driveAccount">
              {connection.account.email}
            </span>
          </DropdownMenu.ItemCustom>
          <DropdownMenu.Item
            data-testid="drive-reconnect"
            onSelect={() => run(reconnectDrive)}
          >
            Reconnect Google Drive
          </DropdownMenu.Item>
        </>
      )}

      {(connection.status === "connected" ||
        connection.status === "needsReconnect") && (
        <DropdownMenu.Item
          data-testid="drive-disconnect"
          title="Stop syncing. Your scenes stay here and in Google Drive."
          onSelect={() => run(disconnectDrive)}
        >
          Disconnect Google Drive
        </DropdownMenu.Item>
      )}
    </>
  );
};
