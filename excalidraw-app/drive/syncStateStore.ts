/**
 * Sync records per Google account: the last-synced baselines and pending
 * deletions. Kept on disconnect, so reconnecting the same account carries on
 * instead of treating every scene as new.
 */

import { createStore, del, get, set, update } from "idb-keyval";

import type { SyncState } from "./syncEngine";

const store = createStore("excalidraw-drive-sync-db", "sync-state");

const pendingDeletionsKey = (accountId: string) =>
  `${accountId}:pendingDeletions`;

export const emptySyncState = (): SyncState => ({
  folderId: null,
  baselines: {},
  deleted: [],
});

export const loadSyncState = async (accountId: string): Promise<SyncState> =>
  (await get<SyncState>(accountId, store)) ?? emptySyncState();

export const saveSyncState = (accountId: string, state: SyncState) =>
  set(accountId, state, store);

/**
 * Deletions are queued separately, so one made while a sync is running isn't
 * overwritten when that sync saves its state.
 */
export const queueDeletion = (accountId: string, sceneId: string) =>
  update<string[]>(
    pendingDeletionsKey(accountId),
    (pending = []) =>
      pending.includes(sceneId) ? pending : [...pending, sceneId],
    store,
  );

export const takePendingDeletions = async (
  accountId: string,
): Promise<string[]> => {
  let taken: string[] = [];
  await update<string[]>(
    pendingDeletionsKey(accountId),
    (pending = []) => {
      taken = pending;
      return [];
    },
    store,
  );
  return taken;
};

export const clearSyncState = async (accountId: string) => {
  await del(accountId, store);
  await del(pendingDeletionsKey(accountId), store);
};
