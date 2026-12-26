/**
 * Leaving a computer that others use: this account's trips and everything else about the traveler go
 * from the browser, and nothing goes from the account. Trips of other accounts stay for them.
 */

import { browserStorage } from '../../lib/stores/persistence.ts';
import { LEGACY_TRIPS_KEY, TRIPS_STORAGE_KEY, useTripsStore } from '../../lib/stores/trips.ts';
import { deleteEverything } from '../profile/deleteEverything.ts';
import { signOutHere } from './authStore.ts';
import { getSyncController, syncState } from './runtime.ts';
import { ownTripIds } from './sync/engine.ts';

const tripsOf = (userId: string) => ownTripIds({ trips: useTripsStore, state: syncState, userId });

/** How many of this account's trips the cloud does not have and will not get. */
export function tripsOnlyHere(userId: string): number {
  const links = syncState.account(userId).trips;
  return tripsOf(userId).filter((id) => {
    const state = Object.hasOwn(links, id) ? links[id]?.state : undefined;
    return state === 'detached' || state === 'rejected';
  }).length;
}

/** Returns what to tell the user if signing out failed; nothing is removed then. */
export async function signOutAndClear(userId: string): Promise<string | null> {
  const failed = await signOutHere();
  if (failed) return failed;
  getSyncController()?.stop();
  useTripsStore.getState().syncFromStorage();
  const ids = tripsOf(userId);
  // First, or what follows would count as trips and a profile the traveler deleted.
  syncState.update((s) => {
    delete s.accounts[userId];
    for (const id of ids) delete s.owners[id];
    if (s.profileOwner === userId) delete s.profileOwner;
  });
  for (const id of ids) useTripsStore.getState().deleteTrip(id);
  try {
    for (const key of [LEGACY_TRIPS_KEY, `${TRIPS_STORAGE_KEY}.corrupt`]) browserStorage()?.removeItem(key);
  } catch {
    // nothing can be stored here, so nothing is left behind
  }
  await deleteEverything();
  return null;
}
