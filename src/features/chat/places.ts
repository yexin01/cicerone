/** Putting a place from a chat card into the plan. Pure. */

import { haversineMeters, centroid } from '../../../shared/engine/geo.ts';
import type { DayPlan, Itinerary, PlaceSummary } from '../../../shared/schemas.ts';

/** The single search of an activity line ("Looking up coffee near Trastevere"), in the agent's words. */
export function searchedFor(label: string | undefined): string | undefined {
  const query = /^Looking up (.+)$/.exec(label ?? '')?.[1];
  return query && !/,| and \d+ more$/.test(query) ? query : undefined;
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
