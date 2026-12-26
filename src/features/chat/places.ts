/** Putting a place from a chat card into the plan. Pure. */

import { haversineMeters, centroid } from '../../../shared/engine/geo.ts';
import { insertActivityAtBestSlot } from '../../../shared/engine/schedule.ts';
import type { ItineraryOp, NewActivity } from '../../../shared/ops.ts';
import {
  ActivitySchema,
  type ActivityType,
  type DayPlan,
  type Itinerary,
  type PlaceSummary,
} from '../../../shared/schemas.ts';

const TYPES: ReadonlyArray<{ type: ActivityType; match: RegExp; own: string; minutes: number }> = [
  {
    type: 'food',
    match: /restaurant|cafe|coffee|bakery|bar\b|food|gelat|lunch|dinner|ramen|pizz/i,
    own: 'Meal stop',
    minutes: 75,
  },
  {
    type: 'culture',
    match: /museum|gallery|church|cathedral|monument|castle|historic|temple|attraction|theat(re|er)/i,
    own: 'Sight to see',
    minutes: 90,
  },
  {
    type: 'nature',
    match: /park(?!ing)|garden|viewpoint|beach|natur|hill/i,
    own: 'Time outdoors',
    minutes: 60,
  },
  { type: 'shopping', match: /shop|market|store/i, own: 'Shopping stop', minutes: 60 },
  { type: 'nightlife', match: /night|club|pub\b/i, own: 'Evening out', minutes: 90 },
];

/** The single search of an activity line ("Looking up coffee near Trastevere"), in the agent's words. */
export function searchedFor(label: string | undefined): string | undefined {
  const query = /^Looking up (.+)$/.exec(label ?? '')?.[1];
  return query && !/,| and \d+ more$/.test(query) ? query : undefined;
}

/**
 * The stop a place card turns into. Google's names and addresses may be shown but not kept: unless
 * the card's name is the app's own label (`ownName`), the stop is titled with the search, or with
 * the kind of place, and only the place id remembers which one it is.
 */
export function activityFor(
  place: PlaceSummary,
  options: { ownName: boolean; searched?: string },
): NewActivity {
  const keepName = place.provider !== 'google' || options.ownName;
  // The first that says something decides: a coffee museum is a museum, whatever its name.
  const described = [
    place.primaryTypeLabel,
    place.primaryType,
    ...(place.types ?? []),
    options.searched,
    keepName ? place.name : undefined,
  ];
  const [kind] = described.flatMap((text = '') => TYPES.find(({ match }) => match.test(text)) ?? []);
  const own = options.searched?.trim() || kind?.own || 'Saved place';
  return {
    title: (keepName ? place.name : own.charAt(0).toUpperCase() + own.slice(1)).slice(0, 200),
    type: kind?.type ?? 'custom',
    durationMinutes: kind?.minutes ?? 60,
    ...(place.provider !== 'google' && place.address ? { location: place.address.slice(0, 300) } : {}),
    place: { provider: place.provider, id: place.id },
    ...(place.location ? { coordinates: place.location } : {}),
  };
}

/** The day already planning a visit to this place, if any. */
export function dayWith(trip: Itinerary, place: PlaceSummary): number | undefined {
  return trip.days.find((day) =>
    day.activities.some((a) => a.place?.provider === place.provider && a.place.id === place.id),
  )?.dayNumber;
}

const distanceTo = (day: DayPlan, place: PlaceSummary) => {
  const centre = centroid(day.activities.flatMap((a) => (a.coordinates ? [a.coordinates] : [])));
  return centre && place.location ? haversineMeters(centre, place.location) : Number.MAX_SAFE_INTEGER;
};

/** The day in view, else the one that spends its time nearest the place. */
export function dayFor(trip: Itinerary, place: PlaceSummary, inView?: number): number | undefined {
  if (trip.days.some((d) => d.dayNumber === inView)) return inView;
  return [...trip.days].sort((a, b) => distanceTo(a, place) - distanceTo(b, place))[0]?.dayNumber;
}

/** Adds the stop where it fits the day best. */
export function addToDay(trip: Itinerary, dayNumber: number, activity: NewActivity): ItineraryOp {
  const day = trip.days.find((d) => d.dayNumber === dayNumber);
  const candidate = ActivitySchema.safeParse({ ...activity, id: 'new', time: '09:00' });
  if (!day || !candidate.success) return { op: 'add_activity', dayNumber, activity };
  // Without a time, so that every position of the day is tried.
  const { index } = insertActivityAtBestSlot(day, { ...candidate.data, time: undefined });
  return { op: 'add_activity', dayNumber, index, activity };
}
