/**
 * Undo from a confirmation. An old toast must never take back something newer, and two changes can
 * carry the same name, so the change is told apart by the trip's revision: it moves with every
 * edit, undo and redo, but not with background travel data.
 */

import { useTripsStore } from '../stores/trips.ts';

export const revisionOf = (tripId: string): number | undefined =>
  useTripsStore.getState().versions[tripId]?.rev;

/**
 * Call right after a change. The returned function takes that change back and says whether it did;
 * it does nothing once anything else has happened to the plan.
 */
export function undoOfLastChange(tripId: string): () => boolean {
  const revision = revisionOf(tripId);
  return () => revisionOf(tripId) === revision && useTripsStore.getState().undo(tripId) !== null;
}
