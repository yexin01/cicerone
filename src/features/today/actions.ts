/** Changes made from Today: one undo step each, taken back only while nothing else has changed. */

import { toastWithUndo, undoIfLatest } from '../../components/trip/undo.ts';
import { toast } from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { revisionOf } from '../../lib/trip/undo.ts';
import type { ItineraryOp } from '../../../shared/ops.ts';

export interface Change {
  tripId: string;
  label: string;
  /** The trip's revision right after it, which is what Undo may take back. */
  revision: number | undefined;
}

/** True while this change is still the last thing done to the trip. */
export const isLatest = (change: Change): boolean => revisionOf(change.tripId) === change.revision;

export const undoChange = (change: Change): boolean => undoIfLatest(change.tripId, change.revision);

/** Applies the operations and offers to take them back. `null` when nothing could be changed. */
export function applyChange(
  tripId: string,
  ops: ItineraryOp[],
  label: string,
  message: string,
): Change | null {
  const before = revisionOf(tripId);
  const result = useTripsStore.getState().applyOps(tripId, ops, { source: 'user', label });
  if (!result || revisionOf(tripId) === before) {
    toast.error(result?.errors[0]?.message ?? 'That could not be changed.');
    return null;
  }
  toastWithUndo(tripId, message);
  return { tripId, label, revision: revisionOf(tripId) };
}
