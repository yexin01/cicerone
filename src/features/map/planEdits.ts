/** The two changes the map can make to a plan. Both are ordinary, undoable edits. */

import { toast } from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { editTrip } from '../../lib/trip/signals.ts';
import type { ItineraryOp, NewActivity } from '../../../shared/ops.ts';

/**
 * Applies one operation and offers to undo it. `false` when the trip refused it (a trip removed in
 * another tab, say), after saying so.
 */
function apply(tripId: string, op: ItineraryOp, label: string, done: string): boolean {
  const result = editTrip(tripId, [op], { label });
  if (!result || result.applied === 0) {
    toast.error('That did not work', {
      description: result?.errors[0]?.message ?? 'The trip was not found.',
    });
    return false;
  }
  toast.success(done, {
    action: {
      label: 'Undo',
      onClick: () => {
        const trips = useTripsStore.getState();
        // Only this change: a later one must not be taken back by an old button.
        if (trips.lastUndoLabel(tripId) === label) trips.undo(tripId);
      },
    },
  });
  return true;
}

export function addToDay(tripId: string, dayNumber: number, activity: NewActivity): boolean {
  return apply(
    tripId,
    { op: 'add_activity', dayNumber, activity },
    `Add ${activity.title} to day ${dayNumber}`,
    `Added to day ${dayNumber}`,
  );
}

export function locateStop(
  tripId: string,
  stop: { activityId: string; title: string },
  place: NonNullable<NewActivity['place']>,
  coordinates: NonNullable<NewActivity['coordinates']>,
): boolean {
  return apply(
    tripId,
    { op: 'update_activity', activityId: stop.activityId, patch: { place, coordinates } },
    `Find ${stop.title} on the map`,
    `“${stop.title}” is on the map`,
  );
}
