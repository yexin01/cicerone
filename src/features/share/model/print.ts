/** What the print page adds to the shared print model. */

import { claimsAPlace } from '../../itinerary/model/lookups.ts';
import { BriefResponseSchema } from '../../../../shared/api.ts';
import type { Itinerary } from '../../../../shared/schemas.ts';

/** Characters that would end or change a query value if typed back as they are. */
const AMBIGUOUS = /[%#&+?]/g;

/**
 * An address short enough to type from paper. The link itself keeps the full one, which a saved
 * PDF can still follow.
 */
export function printableUrl(url: string): string {
  const parsed = new URL(url);
  const host = parsed.host.replace(/^www\./, '');
  const query = parsed.searchParams.get('query');
  if (query === null || parsed.pathname !== '/maps/search/') return `${host}${parsed.pathname}`;
  const typed = query.replace(AMBIGUOUS, (c) => encodeURIComponent(c)).replace(/\s+/g, '+');
  return `${host}/maps/search/?api=1&query=${typed}`;
}

/** The emergency number from a briefing this browser has already fetched; printing fetches none. */
export function cachedEmergencyNumber(
  briefs: ReadonlyArray<readonly [readonly unknown[], unknown]>,
  trip: Itinerary,
): string | undefined {
  const destination = trip.destination.slice(0, 200);
  for (const [key, data] of briefs) {
    // The key is ['brief', destination, countryCode, ...], see `queryKeys.brief`.
    if (key[1] !== destination) continue;
    if (trip.countryCode && key[2] && key[2] !== trip.countryCode) continue;
    const number = BriefResponseSchema.safeParse(data).data?.brief.emergencyNumber?.trim();
    if (number) return number;
  }
  return undefined;
}

/** Ids of the stops that name a place which could not be confirmed: paper must say so too. */
export function unverifiedStops(trip: Itinerary): ReadonlySet<string> {
  return new Set(
    trip.days
      .flatMap((day) => day.activities)
      .filter((a) => claimsAPlace(a.type) && a.verification !== 'verified' && a.verification !== 'ambiguous')
      .map((a) => a.id),
  );
}

/** Whether anything printed comes from OpenStreetMap, which asks to be credited. */
export function usesOpenStreetMap(trip: Itinerary): boolean {
  if (trip.logistics.accommodation.place?.provider === 'osm') return true;
  return trip.days.some((day) =>
    day.activities.some(
      (a) =>
        a.place?.provider === 'osm' ||
        (a.leg?.options.some((o) => o.source === 'osrm' || o.source === 'valhalla') ?? false),
    ),
  );
}
