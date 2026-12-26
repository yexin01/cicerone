/**
 * The files a trip can be turned into. Whatever leaves the app passes `sanitizeForSharing` first,
 * so that map data with an expiry date never ends up in a file that outlives it. The backup is the
 * traveler's own copy to restore from, and follows the rules of what the browser keeps.
 */

import { toGeoJson, toGpx, toKml, toMarkdown, toPlainText } from '../../../../shared/exports.ts';
import type { GeoExport } from '../../../../shared/exports.ts';
import { buildIcs } from '../../../../shared/ics.ts';
import { isValidCoordinates } from '../../../../shared/links.ts';
import type { Activity, Itinerary, LatLng } from '../../../../shared/schemas.ts';
import type { ShareOptions } from '../../../../shared/share.ts';
import { isGooglePlace, sanitizeForSharing } from '../../../../shared/storage.ts';
import { tripName } from '../../../lib/trip/labels.ts';
import type { FileContent } from './download.ts';
import { fileName } from './fileName.ts';
import { shareableTrip } from './shareable.ts';

export type GeoFormat = 'gpx' | 'kml' | 'geojson';

const GEO: Record<GeoFormat, { build: (trip: Itinerary) => GeoExport; type: string }> = {
  gpx: { build: toGpx, type: 'application/gpx+xml' },
  kml: { build: toKml, type: 'application/vnd.google-earth.kml+xml' },
  geojson: { build: toGeoJson, type: 'application/geo+json' },
};

const named = (trip: Itinerary, extension: string) => fileName(tripName(trip), extension);

/** The zone at a point: a table of 30 kB, fetched when first needed. */
const loadZones = () =>
  import('@photostructure/tz-lookup').then(
    ({ default: lookup }) =>
      ({ lat, lng }: LatLng) =>
        lookup(lat, lng),
  );

/**
 * `id` is what the entries are known by. A shared trip gets a new one each time it is opened, so pass
 * the one it was sent with, or a second import doubles every entry.
 */
export async function calendarFile(trip: Itinerary, id = trip.id): Promise<FileContent> {
  // Without the table every stop has the zone of the trip, which is right for most trips.
  const zoneAt = await loadZones().catch(() => undefined);
  return {
    name: named(trip, 'ics'),
    type: 'text/calendar;charset=utf-8',
    content: buildIcs({ ...sanitizeForSharing(trip), id }, zoneAt ? { zoneAt } : {}),
  };
}

export function geoFile(trip: Itinerary, format: GeoFormat): FileContent & { skipped: number } {
  const { build, type } = GEO[format];
  const { content, skipped } = build(sanitizeForSharing(trip));
  return { name: named(trip, format), type, content, skipped };
}

/** The plan for the clipboard. */
export function planText(trip: Itinerary, units: 'metric' | 'imperial'): string {
  return toPlainText(sanitizeForSharing(trip), { units });
}

export function markdownFile(trip: Itinerary, units: 'metric' | 'imperial'): FileContent {
  return {
    name: named(trip, 'md'),
    type: 'text/markdown;charset=utf-8',
    content: toMarkdown(sanitizeForSharing(trip), { units }),
  };
}

const asJson = (trip: Itinerary) => `${JSON.stringify(trip, null, 2)}\n`;

/** Everything of the traveler's own, for restoring. A file outlives any map data with an expiry date. */
export function backupFile(trip: Itinerary): FileContent {
  return {
    name: named(trip, 'json'),
    type: 'application/json',
    content: asJson(sanitizeForSharing(trip)),
  };
}

/** A trip file for somebody else: the same choices as a link, readable by "Restore from a file". */
export function shareableFile(trip: Itinerary, options: ShareOptions): FileContent {
  const shared = shareableTrip(trip, options);
  return {
    // Named after the copy: a title can hold what the copy leaves out.
    name: fileName(tripName(shared), 'shared.json'),
    type: 'application/json',
    content: asJson(shared),
  };
}

export interface GeoAvailability {
  stops: number;
  /** Stops that can go into a map file. */
  placed: number;
  /** Stops left out: no location at all, or one that may not be saved to a file. */
  skipped: number;
  /** Of those, the ones whose location came from Google Maps. */
  fromGoogle: number;
}

export const allActivities = (trip: Itinerary): Activity[] => trip.days.flatMap((day) => day.activities);

export function geoAvailability(trip: Itinerary): GeoAvailability {
  const stops = allActivities(trip);
  const kept = allActivities(sanitizeForSharing(trip));
  const placed = kept.filter((a) => isValidCoordinates(a.coordinates)).length;
  return {
    stops: stops.length,
    placed,
    skipped: stops.length - placed,
    fromGoogle: stops.filter((a) => isGooglePlace(a.place)).length,
  };
}
