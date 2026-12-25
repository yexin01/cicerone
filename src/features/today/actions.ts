/** Changes made from Today: one undo step each, taken back only while nothing else has changed. */

import { toast } from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import type { ItineraryOp } from '../../../shared/ops.ts';

export interface Change {
  tripId: string;
  label: string;
  /** Identifies the undo step this change made. */
  stamp: string;
}

function latest(tripId: string) {
  return useTripsStore.getState().history[tripId]?.past.at(-1);
}

const stampOf = (tripId: string): string => {
  const entry = latest(tripId);
  return entry ? `${entry.label}|${entry.itinerary.updatedAt ?? ''}` : '';
};

/** True while this change is still the last thing done to the trip. */
export const isLatest = (change: Change): boolean => stampOf(change.tripId) === change.stamp;

export function undoChange(change: Change): boolean {
  if (!isLatest(change)) {
    toast.info('The plan has changed since then, so there is nothing safe to undo here.');
    return false;
  }
  return useTripsStore.getState().undo(change.tripId) !== null;
}

/** Applies the operations and offers to take them back. `null` when nothing could be changed. */
export function applyChange(
  tripId: string,
  ops: ItineraryOp[],
  label: string,
  message: string,
): Change | null {
  const before = latest(tripId);
  const result = useTripsStore.getState().applyOps(tripId, ops, { source: 'user', label });
  if (!result || latest(tripId) === before) {
    toast.error(result?.errors[0]?.message ?? 'That could not be changed.');
    return null;
  }
  const change = { tripId, label, stamp: stampOf(tripId) };
  toast.success(message, { action: { label: 'Undo', onClick: () => void undoChange(change) } });
  return change;
}
