/** What the account menu can do. */

import { signOutEverywhere, signOutHere } from './authStore.ts';
import { getSyncController } from './runtime.ts';

const FLUSH_MS = 5000;

export const syncNow = () => getSyncController()?.sync() ?? Promise.resolve(false);

export const addLocalTrips = () => getSyncController()?.addLocalTrips() ?? Promise.resolve(false);

/** Sends what is waiting; returns how many changes could not be sent in time. */
export const unsentChanges = () => getSyncController()?.flush(FLUSH_MS) ?? Promise.resolve(0);

export const signOut = signOutHere;

/**
 * Removes this account's trips and profile from the cloud, then signs out everywhere. The trips in
 * this browser stay. Throws (and changes nothing here) when the cloud could not be cleared.
 */
export async function deleteCloudData(): Promise<void> {
  const controller = getSyncController();
  if (!controller) throw new Error('Sync is not running.');
  await controller.deleteCloudData();
  await signOutEverywhere();
}
