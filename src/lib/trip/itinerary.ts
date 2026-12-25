/** Small pure helpers about itineraries that the stores and services share. */

import type { Waypoint } from '../../../shared/api.ts';
import { mergeWarnings, validateItinerary } from '../../../shared/engine/validate.ts';
import { mergePreferences } from '../../../shared/personalization.ts';
import type { Activity, DayPlan, Itinerary, TravelPreferences } from '../../../shared/schemas.ts';

/** Structural equality of JSON-like data; `undefined` properties count as absent. */
export function isEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) if (!isEqual(left[key], right[key])) return false;
  return true;
}

/** Equality of everything the traveler sees as their plan (not the modification stamp). */
export function sameContent(a: Itinerary, b: Itinerary): boolean {
  return a === b || isEqual({ ...a, updatedAt: undefined }, { ...b, updatedAt: undefined });
}

/** The trip's own preferences on top of the traveler's profile. */
export function effectivePreferences(itinerary: Itinerary, profile?: TravelPreferences): TravelPreferences {
  return mergePreferences(profile, itinerary.preferences);
}

/** How a routing provider can find a stop; `null` when it cannot. */
export function waypointOf(activity: Activity): Waypoint | null {
  if (activity.coordinates) return { location: activity.coordinates };
  if (activity.place?.provider === 'google') return { placeId: activity.place.id };
  return null;
}

/** Identifies where a stop is, independently of what it is called or when it happens. */
function positionKey(activity: Activity): string | null {
  if (!waypointOf(activity)) return null;
  if (activity.place) return `${activity.place.provider}:${activity.place.id}`;
  const { lat, lng } = activity.coordinates!;
  return `${lat.toFixed(5)},${lng.toFixed(5)}`;
}

/**
 * Identifies a journey between two places. Fares are for the party in the trip currency, so those
 * belong to the identity too. `null` when either end cannot be located.
 */
export function hopKey(itinerary: Itinerary, from: Activity, to: Activity): string | null {
  const a = positionKey(from);
  const b = positionKey(to);
  return a && b ? `${a}>${b}|${itinerary.currency}|${itinerary.travelers ?? 1}` : null;
}

export interface Hop {
  key: string;
  dayNumber: number;
  date: string;
  from: Activity;
  to: Activity;
}

/** Journeys between consecutive stops of a day where both ends can be located. */
export function hopsOf(itinerary: Itinerary, dayNumbers?: ReadonlyArray<number>): Hop[] {
  return itinerary.days.flatMap((day: DayPlan) => {
    if (dayNumbers && !dayNumbers.includes(day.dayNumber)) return [];
    return day.activities.flatMap((from, i) => {
      const to = day.activities[i + 1];
      const key = to ? hopKey(itinerary, from, to) : null;
      return to && key ? [{ key, dayNumber: day.dayNumber, date: day.date, from, to }] : [];
    });
  });
}

/**
 * No travel data yet: no leg, a leg without options (what storage keeps of a Google route: only the
 * chosen mode), or only the figures the v1 language model made up.
 */
export function needsLeg(from: Activity): boolean {
  return !from.leg?.options.length || from.leg.options.every((o) => o.source === 'llm');
}

/**
 * Recomputes the engine's warnings. The browser has no opening hours, so what an earlier
 * verification found about hours is kept for stops that still carry it.
 */
export function revalidate(itinerary: Itinerary, preferences: TravelPreferences): Itinerary {
  const result = validateItinerary(itinerary, { preferences });
  for (const day of itinerary.days) {
    for (const activity of day.activities) {
      const known = activity.warnings?.find((w) => w.code === 'hours_unknown');
      if (!known) continue;
      const found = result.byActivity[activity.id] ?? [];
      if (!found.some((w) => w.code === 'hours_unknown' || w.code === 'closed')) {
        result.byActivity[activity.id] = [...found, known];
      }
    }
  }
  return mergeWarnings(itinerary, result);
}

/** Route geometry is bulky, useless to the server and provider content; requests leave it out. */
export function itineraryForRequest(itinerary: Itinerary): Itinerary {
  return {
    ...itinerary,
    days: itinerary.days.map((day) => ({
      ...day,
      activities: day.activities.map((activity) => {
        if (!activity.leg?.options.some((o) => o.polyline !== undefined)) return activity;
        const options = activity.leg.options.map(({ polyline: _polyline, ...option }) => option);
        return { ...activity, leg: { ...activity.leg, options } };
      }),
    })),
  };
}
