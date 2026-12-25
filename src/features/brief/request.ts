/** What the briefing asks for, and what makes a saved copy still fit the trip. */

import type { z } from 'zod';
import { tripDateRange } from '../../lib/trip/selectors.ts';
import type { BriefRequestSchema } from '../../../shared/api.ts';
import type { TravelerProfile } from '../../../shared/profile.ts';
import type { Itinerary } from '../../../shared/schemas.ts';

const MAX_HINTS = 60;

/** A three-letter currency code in capitals, or `undefined`. */
export function currencyCode(value: string | undefined): string | undefined {
  const code = value?.trim().toUpperCase();
  return code && /^[A-Z]{3}$/.test(code) ? code : undefined;
}

export function briefRequest(
  trip: Itinerary,
  profile: TravelerProfile,
): z.input<typeof BriefRequestSchema> | null {
  const destination = trip.destination.trim().slice(0, 200);
  if (!destination) return null;
  const range = tripDateRange(trip);
  const home = currencyCode(profile.homeCurrency);
  const hints = [
    ...new Set(
      trip.days
        .flatMap((day) => day.activities)
        .filter((a) => a.type !== 'logistics' && a.type !== 'transport' && a.type !== 'blocked')
        .map((a) => a.title),
    ),
  ].slice(0, MAX_HINTS);
  return {
    destination,
    ...(trip.countryCode?.length === 2 ? { countryCode: trip.countryCode } : {}),
    ...(trip.center ? { location: trip.center } : {}),
    ...(range ? { startDate: range.start, endDate: range.end } : {}),
    ...(home ? { homeCurrency: home } : {}),
    profile,
    ...(hints.length > 0 ? { activityHints: hints } : {}),
  };
}

/** A saved brief is shown only for the destination and dates it was written for. */
export function briefSignature(trip: Itinerary): string {
  const range = tripDateRange(trip);
  return JSON.stringify([trip.destination.trim(), range?.start ?? null, range?.end ?? null]);
}
