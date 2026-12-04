import DropdownMenu from "@excalidraw/excalidraw/components/dropdownMenu/DropdownMenu";

import { useAtomValue } from "../app-jotai";

import {
  connectDrive,
  disconnectDrive,
  driveConnectionAtom,
  isDriveSyncAvailable,
  reconnectDrive,
} from "./driveConnection";

const formatTime = (epochMs: number) =>
  new Date(epochMs).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });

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

  if (!isDriveSyncAvailable()) {
    return null;
  }

  return (
    <>
      <DropdownMenu.Separator />
      {connection.status === "disconnected" && (
        <DropdownMenu.Item
          data-testid="drive-connect"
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
        <DropdownMenu.ItemCustom
          className="SceneSwitcher__driveStatus"
          data-testid="drive-status"
          title={`Access valid until ${formatTime(connection.expiresAt)}`}
        >
          <span>Google Drive connected</span>
          <span className="SceneSwitcher__driveAccount">
            {connection.account.email}
          </span>
        </DropdownMenu.ItemCustom>
      )}

      {connection.status === "needsReconnect" && (
        <>
          <DropdownMenu.Item
            data-testid="drive-reconnect"
            onSelect={() => run(reconnectDrive)}
          >
            Reconnect Google Drive
          </DropdownMenu.Item>
          <DropdownMenu.ItemCustom className="SceneSwitcher__driveStatus">
            <span className="SceneSwitcher__driveAccount">
              {connection.account.email}
            </span>
          </DropdownMenu.ItemCustom>
        </>
      )}

      {(connection.status === "connected" ||
        connection.status === "needsReconnect") && (
        <DropdownMenu.Item
          data-testid="drive-disconnect"
          onSelect={() => run(disconnectDrive)}
        >
          Disconnect Google Drive
        </DropdownMenu.Item>
      )}
    </>
  );
};
