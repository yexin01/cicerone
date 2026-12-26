/** The edits that put a place into a trip, each one step that can be undone from its toast. */

import { editWithUndo } from '../../components/trip/undo.ts';
import { insertActivityAtBestSlot } from '../../../shared/engine/schedule.ts';
import type { NewActivity } from '../../../shared/ops.ts';
import type { Activity, DayPlan, Itinerary } from '../../../shared/schemas.ts';
import type { PlaceSelection } from './PlaceAutocomplete.tsx';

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
    title: `Added to day ${dayNumber}`,
  });
}

/** Ties a stop to the real place that was picked for it. The stop keeps its title and its time. */
export function matchStop(tripId: string, stop: Activity, { name, ref, location }: PlaceSelection): boolean {
  if (!ref) return false;
  return editWithUndo(
    tripId,
    [
      {
        op: 'update_activity',
        activityId: stop.id,
        patch: {
          // A Google name is not stored: the id is enough to read it again.
          place: { provider: ref.provider, id: ref.id, ...(ref.provider === 'google' ? {} : { name }) },
          ...(location ? { coordinates: location } : {}),
        },
      },
    ],
    { label: `Match ${stop.title} to a place`, title: 'Place matched' },
  );
}
