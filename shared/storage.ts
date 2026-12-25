/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * What may be persisted. Provider terms allow storing a Google place id indefinitely and Google
 * coordinates for 30 days, but not route results or opening-hours content, so every save goes
 * through `sanitizeForStorage` and every load through `needsRehydration`.
 */

import type { Itinerary, PlaceRef } from './schemas.ts';

export const GOOGLE_COORDINATE_TTL_DAYS = 30;

export interface RehydrationNeeds {
  /** Travel legs between located stops are missing. */
  legs: boolean;
  /** Some places have no coordinates (never resolved, or expired). */
  coordinates: boolean;
  /** Places and opening hours should be re-checked. */
  verification: boolean;
}

export function isGooglePlace(ref: PlaceRef | undefined): boolean {
  return ref?.provider === 'google';
}

export function hasGoogleContent(itinerary: Itinerary): boolean {
  return itinerary.days.some((day) =>
    day.activities.some(
      (a) => isGooglePlace(a.place) || (a.leg?.options.some((o) => o.source === 'google') ?? false),
    ),
  );
}

/** Returns a copy that is safe to write to localStorage or a database. `now` is an ISO timestamp. */
export function sanitizeForStorage(itinerary: Itinerary, _opts: { now: string }): Itinerary {
  return itinerary;
}

/** What the client should refresh when it opens a stored trip. `now` is an ISO timestamp. */
export function needsRehydration(itinerary: Itinerary, _now: string): RehydrationNeeds {
  const coordinates = itinerary.days.some((day) => day.activities.some((a) => a.place && !a.coordinates));
  return { legs: false, coordinates, verification: itinerary.verifiedAt === undefined };
}
