/** What is shared between the background sync and the account menu. */

import { create } from 'zustand';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import type { SyncController } from './sync/controller.ts';
import { createSyncStateStore } from './sync/state.ts';
import { IDLE_STATUS } from './sync/status.ts';
import type { CloudStatus } from './sync/status.ts';

export const syncState = createSyncStateStore(undefined, [useTripsStore, useProfileStore]);

export const useCloudStore = create<CloudStatus>()(() => IDLE_STATUS);

let controller: SyncController | null = null;

export function setSyncController(next: SyncController | null): void {
  controller = next;
  if (!next) useCloudStore.setState(IDLE_STATUS, true);
}

/** The sync of the signed-in account, while there is one. */
export const getSyncController = () => controller;
