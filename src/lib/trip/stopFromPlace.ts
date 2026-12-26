/** The stop a place becomes that was found in a search, on the map, in a conversation or an import. */

import { kindOfPlace, kindOfWords, visitOf } from '../../../shared/engine/placeKind.ts';
import type { NewActivity } from '../../../shared/ops.ts';
import type { ActivityType, PlaceSummary } from '../../../shared/schemas.ts';

/** What to call a stop when neither its name nor any words of the traveler may be kept. */
const UNNAMED: Partial<Record<ActivityType, string>> = {
  food: 'Food stop',
  culture: 'Sight',
  nature: 'Outdoor stop',
  leisure: 'Leisure stop',
  shopping: 'Shop',
  nightlife: 'Night out',
};

export interface StopWishes {
  /** What was searched for. It tells which meal this is, and names a stop that may not keep its name. */
  searched?: string | undefined;
  /** A title in the traveler's or the app's own words. */
  title?: string | undefined;
  /** What its source or the traveler said it is. */
  type?: ActivityType | undefined;
}

/**
 * Google's names and addresses may be shown but not kept: unless there is a title of our own, such a
 * stop is called what was searched for, and only the place id remembers which place it is. The real
 * name is read at view time. Without a place, what the traveler typed or a file said is all there is.
 */
export function stopFromPlace(place: PlaceSummary | undefined, wishes: StopWishes = {}): NewActivity {
  const kept = place?.provider === 'google' ? undefined : place;
  const [title = '', searched = '', name = ''] = [wishes.title, wishes.searched, kept?.name].map((text) =>
    text?.trim(),
  );
  // what was asked for says more than the name on the door: dinner at “The Breakfast Club” is a dinner
  const words = title === name ? [searched, name] : [title, searched, name];
  const type = wishes.type ?? (place ? kindOfPlace(place, ...words) : kindOfWords(title)) ?? 'custom';
  const called = title || name || searched.charAt(0).toLocaleUpperCase() + searched.slice(1) || UNNAMED[type];
  return {
    title: (called ?? 'Saved place').slice(0, 200),
    ...(kept?.address ? { location: kept.address.slice(0, 300) } : {}),
    ...visitOf(type, place, ...words),
    ...(place ? { place: { provider: place.provider, id: place.id } } : {}),
    ...(place?.location ? { coordinates: place.location } : {}),
  };
}
