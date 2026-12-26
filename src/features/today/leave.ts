/**
 * When to set off for the next stop. The journey comes from the leg chosen in the plan; where there
 * is none, from a straight-line estimate, and it says which it is.
 */

import { estimateLegOptions, haversineMeters } from '../../../shared/engine/geo.ts';
import { getSelectedOption, legPreferences, pickDefaultOption } from '../../../shared/engine/transport.ts';
import type {
  Itinerary,
  LatLng,
  TransportOption,
  TravelMode,
  TravelPreferences,
} from '../../../shared/schemas.ts';
import type { DayStop } from './dayModel.ts';

/** Closer than this, the traveler has arrived. */
const HERE_METERS = 80;
/** From further away one does not set off for a stop: the traveler is still at home, or passing time. */
const FAR_METERS = 100_000;
const ROUTED: ReadonlySet<TransportOption['source']> = new Set(['google', 'osrm', 'valhalla']);

export interface Travel {
  from: 'previous' | 'stay' | 'here';
  /** The title of the previous stop, when that is where the journey starts. */
  fromTitle?: string;
  mode: TransportOption['mode'];
  minutes: number;
  distanceMeters: number | undefined;
  /** Not from a route planner: worked out from the straight-line distance. */
  estimated: boolean;
}

interface TravelRequest {
  stops: readonly DayStop[];
  next: DayStop;
  itinerary: Itinerary;
  /** The traveler's position, only when they shared it on this page. */
  here?: LatLng | undefined;
  preferences?: TravelPreferences | undefined;
}

/** A journey the way this traveler gets around, from the straight-line distance. */
export function estimate(
  from: LatLng,
  to: LatLng,
  { logistics }: Itinerary,
  own: TravelPreferences | undefined,
) {
  const preferences = legPreferences(own ?? {}, logistics.arrival.type);
  const modes: TravelMode[] = ['walk', ...(preferences.transportModes ?? [])];
  const option = pickDefaultOption(estimateLegOptions(from, to, { modes }), preferences);
  return option
    ? {
        mode: option.mode,
        minutes: option.durationMinutes,
        distanceMeters: option.distanceMeters,
        estimated: true,
      }
    : null;
}

export function travelTo({ stops, next, itinerary, here, preferences }: TravelRequest): Travel | null {
  const to = next.activity.coordinates;
  const away = here && to ? haversineMeters(here, to) : Infinity;
  if (away <= HERE_METERS) {
    return { from: 'here', mode: 'walk', minutes: 0, distanceMeters: 0, estimated: true };
  }
  if (here && to && away <= FAR_METERS) {
    const found = estimate(here, to, itinerary, preferences);
    if (found) return { from: 'here', ...found };
  }

  const previous = stops[next.index - 1]?.activity;
  if (previous) {
    const fromTitle = previous.title;
    const option = getSelectedOption(previous.leg);
    if (option) {
      return {
        from: 'previous',
        fromTitle,
        mode: option.mode,
        minutes: option.durationMinutes,
        distanceMeters: option.distanceMeters,
        estimated: !ROUTED.has(option.source),
      };
    }
    if (previous.coordinates && to) {
      const found = estimate(previous.coordinates, to, itinerary, preferences);
      return found ? { from: 'previous', fromTitle, ...found } : null;
    }
    return null;
  }

  const stay = itinerary.logistics.accommodation.coordinates;
  if (stay && to) {
    const found = estimate(stay, to, itinerary, preferences);
    return found ? { from: 'stay', ...found } : null;
  }
  return null;
}

/**
 * The minute of the day to set off. An estimated journey is not worth a precise-looking figure:
 * it is rounded down to five minutes, which also errs on the early side.
 */
export function leaveMinute(start: number, travel: Travel): number {
  const exact = start - travel.minutes;
  return travel.estimated ? Math.floor(exact / 5) * 5 : exact;
}
