/** The edits that put a place into a trip, each one step that can be undone from its toast. */

import { editWithUndo } from '../../components/trip/undo.ts';
import { slotFor } from '../../lib/trip/placing.ts';
import type { NewActivity } from '../../../shared/ops.ts';
import type { Activity, Itinerary } from '../../../shared/schemas.ts';
import type { PlaceSelection } from './PlaceAutocomplete.tsx';

/** Adds the stop where it fits the day best. */
export function addToDay(trip: Itinerary, tripId: string, dayNumber: number, activity: NewActivity): boolean {
  const day = trip.days.find((d) => d.dayNumber === dayNumber);
  if (!day) return false;
  const index = slotFor(trip, day, activity);
  return editWithUndo(tripId, [{ op: 'add_activity', dayNumber, index, activity }], {
    label: `Add ${activity.title} to day ${dayNumber}`,
    title: `Added to day ${dayNumber}`,
  });
}

/**
 * Ties a stop to the real place that was picked for it. The stop keeps its title and its time, but not
 * the address it had: that is where some other place is.
 */
export function matchStop(
  tripId: string,
  stop: Activity,
  { name, address = '', ref, location }: PlaceSelection,
): boolean {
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
          verification: 'verified',
          location: address,
          ...(location ? { coordinates: location } : {}),
        },
      },
    ],
    { label: `Match ${stop.title} to a place`, title: 'Place matched' },
  );
}
