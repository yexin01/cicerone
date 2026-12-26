import { guessStopType, mealTime } from '../../lib/trip/stopType.ts';
import type { NewActivity } from '../../../shared/ops.ts';
import type { ActivityType, PlaceSummary } from '../../../shared/schemas.ts';

/** What to call a stop when neither its name nor any words of the traveler may be kept. */
const UNNAMED: Partial<Record<ActivityType, string>> = {
  food: 'Food stop',
  culture: 'Sight',
  nature: 'Outdoor stop',
  shopping: 'Shop',
  nightlife: 'Night out',
};

/**
 * The stop to add for a search result. A Google name or address is never copied into the trip (it
 * may not be stored): such a stop keeps the traveler's own search words and the place id, and the
 * real name is read at view time.
 */
export function activityFromPlace(place: PlaceSummary, searched: string): NewActivity {
  const google = place.provider === 'google';
  const type =
    guessStopType(place.primaryTypeLabel, place.primaryType, ...(place.types ?? []), searched) ?? 'custom';
  const own = searched.trim() || (UNNAMED[type] ?? 'Saved place');
  return {
    title: google ? own.charAt(0).toUpperCase() + own.slice(1) : place.name,
    ...(google || !place.address ? {} : { location: place.address }),
    type,
    ...mealTime(type, searched),
    durationMinutes: 60,
    place: { provider: place.provider, id: place.id },
    ...(place.location ? { coordinates: place.location } : {}),
  };
}
