/** What the print page adds to the shared print model. */

import { claimsAPlace } from '../../itinerary/model/lookups.ts';
import { BriefResponseSchema } from '../../../../shared/api.ts';
import type { DestinationBrief, Itinerary } from '../../../../shared/schemas.ts';
import type { SavedBrief } from '../../brief/store.ts';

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

/**
 * "112", or with the country it works in when the trip goes through several. A country whose number
 * is not known is named as such; nothing is said when the briefing knows no country.
 */
function emergencyNumbers(brief: DestinationBrief | undefined): string | undefined {
  if (!brief?.otherCountries?.length) {
    const number = brief?.emergencyNumber?.trim();
    if (number) return number;
    return brief?.countryName ? 'Not confirmed. Ask your hotel or host when you arrive.' : undefined;
  }
  return [brief, ...brief.otherCountries]
    .flatMap(({ countryName, emergencyNumber }) =>
      countryName ? [`${countryName}: ${emergencyNumber ?? 'not confirmed'}`] : [],
    )
    .join('; ');
}

/** The emergency number from a briefing this browser has fetched or kept; printing fetches none. */
export function knownEmergencyNumber(
  briefs: ReadonlyArray<readonly [readonly unknown[], unknown]>,
  saved: SavedBrief | undefined,
  trip: Itinerary,
): string | undefined {
  const destination = trip.destination.trim().slice(0, 200);
  for (const [key, data] of briefs) {
    // The key is ['brief', destination, countryCode, ...], see `queryKeys.brief`.
    if (key[1] !== destination) continue;
    if (trip.countryCode && key[2] && key[2] !== trip.countryCode) continue;
    const number = emergencyNumbers(BriefResponseSchema.safeParse(data).data?.brief);
    if (number) return number;
  }
  // other dates change nothing about it, another place does
  if (saved?.brief.destination !== destination) return undefined;
  if (trip.countryCode && saved.brief.countryCode && saved.brief.countryCode !== trip.countryCode) {
    return undefined;
  }
  return emergencyNumbers(saved.brief);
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
