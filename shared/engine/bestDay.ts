import type { Itinerary, LatLng } from '../schemas.ts';
import { haversineMeters } from './geo.ts';

export interface BestDay {
  dayNumber: number;
  /** Why this day: its stops are closest, it is in the same city, or it simply has most room. */
  reason: 'near' | 'city' | 'room';
}

/** City names as typed: case and outer spaces do not count. */
export const sameName = (a: string, b: string) =>
  a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/**
 * The day that suits a place: in its city if the trip names one, then nearest to what is already
 * planned (the lighter day winning between equals), else the day with the most room. With `today`,
 * a day that is over is no choice while there are others.
 */
export function bestDayForPlace(
  trip: Itinerary,
  { city, coordinates }: { city?: string | undefined; coordinates?: LatLng | undefined },
  today?: string,
): BestDay | null {
  const ahead = trip.days.filter((d) => today === undefined || d.date >= today);
  const days = ahead.length > 0 ? ahead : trip.days;
  const inCity = city ? days.filter((d) => d.city !== undefined && sameName(d.city, city)) : [];
  const candidates = inCity.length > 0 ? inCity : days;

  if (coordinates) {
    const near = candidates
      .map((day) => ({
        day,
        // Distances in steps of 250 m, so that a lighter day wins between equally close ones.
        steps: Math.round(
          Math.min(
            ...day.activities.flatMap((a) =>
              a.coordinates ? [haversineMeters(a.coordinates, coordinates)] : [],
            ),
          ) / 250,
        ),
      }))
      .filter((entry) => Number.isFinite(entry.steps))
      .sort((a, b) => a.steps - b.steps || a.day.activities.length - b.day.activities.length)[0];
    if (near) return { dayNumber: near.day.dayNumber, reason: 'near' };
  }

  const emptiest = [...candidates].sort(
    (a, b) => a.activities.length - b.activities.length || a.dayNumber - b.dayNumber,
  )[0];
  return emptiest ? { dayNumber: emptiest.dayNumber, reason: inCity.length > 0 ? 'city' : 'room' } : null;
}
