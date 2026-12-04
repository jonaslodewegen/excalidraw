/**
 * The Drive side of sync (`DriveScenes`): each scene is one `.excalidraw` file,
 * images included, that opens in any Excalidraw.
 */

import { MIME_TYPES } from "@excalidraw/common";
import { loadFromBlob } from "@excalidraw/excalidraw/data/blob";
import { serializeAsJSON } from "@excalidraw/excalidraw/data/json";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";

import {
  createSceneFolder,
  DriveError,
  downloadFile,
  findSceneFolder,
  getFileMetadata,
  listSceneFiles,
  SCENE_ID_PROPERTY,
  SCENE_PROPERTY,
  trashFile,
  uploadFile,
} from "./driveClient";

import type { DriveScenes } from "./syncEngine";

const EXTENSION = ".excalidraw";

const sceneNameFromFileName = (fileName: string) =>
  fileName.endsWith(EXTENSION)
    ? fileName.slice(0, -EXTENSION.length)
    : fileName;

/**
 * @param getAccessToken returns the current token, or null once it has expired,
 *   which stops the sync as a login problem
 */
export const createDriveScenes = (
  getAccessToken: () => string | null,
): DriveScenes => {
  const token = () => {
    const accessToken = getAccessToken();
    if (!accessToken) {
      throw new DriveError("Google Drive login expired", 401);
    }
    return accessToken;
  };

  // names from the latest listing, so downloads don't need another request
  const fileNames = new Map<string, string>();

  return {
    async ensureFolder(knownFolderId) {
      if (knownFolderId) {
        const folder = await getFileMetadata<{ trashed?: boolean }>(
          token(),
          knownFolderId,
          "id,trashed",
        );
        if (folder && !folder.trashed) {
          return knownFolderId;
        }
      }
      return (
        (await findSceneFolder(token())) ?? (await createSceneFolder(token()))
      );
    },

    async list() {
      const files = await listSceneFiles(token());
      fileNames.clear();
      return files.flatMap((file) => {
        const sceneId = file.appProperties?.[SCENE_ID_PROPERTY];
        if (!sceneId) {
          return [];
        }
        fileNames.set(file.id, file.name);
        return [
          {
            fileId: file.id,
            sceneId,
            version: String(file.version),
            modifiedTime: file.modifiedTime,
          },
        ];
      });
    },

    async download(fileId) {
      const [text, fileName] = await Promise.all([
        downloadFile(token(), fileId),
        fileNames.get(fileId) ??
          getFileMetadata<{ name: string }>(token(), fileId, "name").then(
            (file) => file?.name ?? "Untitled",
          ),
      ]);
      const data = await loadFromBlob(
        new Blob([text], { type: MIME_TYPES.excalidraw }),
        null,
        null,
      );
      return {
        name: sceneNameFromFileName(fileName),
        elements: data.elements,
        appState: data.appState as unknown as Record<string, unknown>,
        files: data.files,
      };
    },

    async upload({ fileId, sceneId, folderId, content }) {
      const serialized = serializeAsJSON(
        content.elements as readonly ExcalidrawElement[],
        content.appState as Partial<AppState>,
        content.files as BinaryFiles,
        "local",
      );
      const file = await uploadFile(token(), {
        fileId,
        mimeType: MIME_TYPES.excalidraw,
        content: serialized,
        metadata: {
          name: `${content.name}${EXTENSION}`,
          mimeType: MIME_TYPES.excalidraw,
          appProperties: {
            [SCENE_PROPERTY.key]: SCENE_PROPERTY.value,
            [SCENE_ID_PROPERTY]: sceneId,
          },
          // a file's folder is only set when it's created, so a file moved
          // elsewhere in Drive stays where its owner put it
          ...(!fileId && { parents: [folderId] }),
        },
      });
      fileNames.set(file.id, `${content.name}${EXTENSION}`);
      return {
        fileId: file.id,
        version: String(file.version),
        modifiedTime: file.modifiedTime,
      };
    },

    async getVersion(fileId) {
      const file = await getFileMetadata<{
        version: string;
        trashed?: boolean;
      }>(token(), fileId, "version,trashed");
      return file && !file.trashed ? String(file.version) : null;
    },

    async trash(fileId) {
      await trashFile(token(), fileId);
    },
  };
};
