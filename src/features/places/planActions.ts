/** The edits this folder makes to a trip, each one step that can be undone from its toast. */

import { toast } from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { editTrip } from '../../lib/trip/signals.ts';
import { insertActivityAtBestSlot } from '../../../shared/engine/schedule.ts';
import type { ItineraryOp, NewActivity } from '../../../shared/ops.ts';
import type { DayPlan, Itinerary } from '../../../shared/schemas.ts';

export function editWithUndo(
  tripId: string,
  ops: ItineraryOp[],
  { label, done }: { label: string; done: string },
): boolean {
  const result = editTrip(tripId, ops, { label });
  if (!result?.applied) {
    toast.error(result?.errors[0]?.message ?? 'That change could not be made.');
    return false;
  }
  const undoLabel = useTripsStore.getState().lastUndoLabel(tripId);
  toast.success(done, {
    action: {
      label: 'Undo',
      onClick: () => {
        const trips = useTripsStore.getState();
        // Only while it is still the last change: undo never takes back something newer.
        if (trips.lastUndoLabel(tripId) === undoLabel) trips.undo(tripId);
      },
    },
  });
  return true;
}

/** Where in the day the stop fits with the fewest clashes and the shortest detour. */
export function bestSlot(day: DayPlan, activity: NewActivity): number {
  return insertActivityAtBestSlot(day, {
    description: '',
    location: '',
    estimatedCost: 0,
    isLocked: false,
    feedback: 'neutral',
    ...activity,
    id: 'candidate',
  }).index;
}

export function addToDay(trip: Itinerary, tripId: string, dayNumber: number, activity: NewActivity): boolean {
  const day = trip.days.find((d) => d.dayNumber === dayNumber);
  if (!day) return false;
  return editWithUndo(tripId, [{ op: 'add_activity', dayNumber, index: bestSlot(day, activity), activity }], {
    label: `Add ${activity.title} to day ${dayNumber}`,
    done: `Added to day ${dayNumber}`,
  });
}
