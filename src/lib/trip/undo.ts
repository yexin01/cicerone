/**
 * Undo from a confirmation. An old toast must never take back something newer, and two changes can
 * carry the same name, so the change is told apart by the trip's revision: it moves with every
 * edit, undo and redo, but not with background travel data.
 */

import { useTripsStore } from '../stores/trips.ts';

export const revisionOf = (tripId: string): number | undefined =>
  useTripsStore.getState().versions[tripId]?.rev;

/** Takes back the change that led to `revision`. False, with nothing done, once anything newer has happened. */
export const undoAt = (tripId: string, revision: number | undefined): boolean =>
  revisionOf(tripId) === revision && useTripsStore.getState().undo(tripId) !== null;
