/** What a map draws for a trip: pins, straight lines per day and what could not be placed. */

import { dayColorNumber, locatedStops, allStops } from '../../lib/trip/selectors.ts';
import { isGooglePlace } from '../../../shared/storage.ts';
import { isValidCoordinates } from '../../../shared/links.ts';
import type { Itinerary, LatLng } from '../../../shared/schemas.ts';

export interface Pin {
  id: string;
  at: LatLng;
  dayNumber: number;
  /** Position within the day, from 1. */
  number: number;
  color: number;
  title: string;
  time: string;
  /** The accessible name of the pin. */
  name: string;
}

export interface MapModel {
  pins: Pin[];
  lines: Array<{ dayNumber: number; color: number; points: LatLng[] }>;
  stay: { name: string; at: LatLng } | null;
  /** Stops without a position. */
  unplaced: number;
  /** Stops from Google Places, which may not be drawn on another provider's map. */
  withheld: number;
}

/**
 * `dayNumber` limits the model to one day. With `withholdGoogle` (any map that is not Google's)
 * positions that came from Google are left out.
 */
export function mapModel(
  trip: Itinerary,
  dayNumber: number | null,
  { withholdGoogle }: { withholdGoogle: boolean },
): MapModel {
  const inView = (day: number) => dayNumber === null || day === dayNumber;
  const stops = allStops(trip).filter((s) => inView(s.dayNumber));
  const located = locatedStops(trip).filter((s) => inView(s.dayNumber));
  const allowed = located.filter((s) => !(withholdGoogle && isGooglePlace(s.activity.place)));
  const pins = allowed.flatMap((stop): Pin[] => {
    const at = stop.activity.coordinates;
    if (!isValidCoordinates(at)) return [];
    const number = stop.index + 1;
    return [
      {
        id: stop.activity.id,
        at,
        dayNumber: stop.dayNumber,
        number,
        color: dayColorNumber(stop.dayNumber),
        title: stop.activity.title,
        time: stop.activity.time,
        name: `Day ${stop.dayNumber}, stop ${number}: ${stop.activity.title}`,
      },
    ];
  });
  const lines = [...new Set(pins.map((p) => p.dayNumber))].map((day) => ({
    dayNumber: day,
    color: dayColorNumber(day),
    points: pins.filter((p) => p.dayNumber === day).map((p) => p.at),
  }));
  const { accommodation } = trip.logistics;
  const stayAllowed = !(withholdGoogle && isGooglePlace(accommodation.place));
  return {
    pins,
    lines: lines.filter((l) => l.points.length > 1),
    stay:
      stayAllowed && isValidCoordinates(accommodation.coordinates)
        ? { name: accommodation.name || 'Your stay', at: accommodation.coordinates }
        : null,
    unplaced: stops.length - located.length,
    withheld: located.length - allowed.length,
  };
}
