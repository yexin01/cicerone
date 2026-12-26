/**
 * Opening hours from OpenStreetMap for a place known only by our own name and its coordinates.
 * The Google reference mode uses it, where Google's hours may not be used.
 */
import { haversineMeters } from '../../../shared/engine/geo.ts';
import { todayInTimeZone } from '../../../shared/engine/time.ts';
import type { LatLng, OpeningHours } from '../../../shared/schemas.ts';
import type { ProviderContext } from '../context.ts';
import { closestName, SAME_PLACE } from './nameMatch.ts';
import { parseOsmOpeningHours } from './openingHours.ts';
import { openData } from './openServices.ts';
import { splitQuery } from './proximity.ts';
import { timeZoneAt } from './timeZone.ts';

const RADIUS_METERS = 80;

export interface OsmHoursMatch {
  openingHours: OpeningHours;
  /** `osm:way/123` */
  osmId: string;
}

/** `null` when nothing nearby matches the name, or nothing readable is known. Never throws. */
export async function lookupOsmHours(
  ctx: ProviderContext,
  query: { name: string; location: LatLng; forDate?: string; signal?: AbortSignal },
): Promise<OsmHoursMatch | null> {
  const { location, forDate, signal } = query;
  // our own label may read "Pantheon, Rome"; only the first part names the place
  const { name } = splitQuery(query.name);
  const timeZone = timeZoneAt(location);
  if (!name.trim() || !timeZone) return null;
  try {
    const around = `(around:${RADIUS_METERS},${location.lat.toFixed(5)},${location.lng.toFixed(5)})`;
    const features = await openData(ctx).overpass(
      `[out:json][timeout:10];nwr["opening_hours"]["name"]${around};out center tags 60;`,
      signal,
    );
    const date = forDate ?? todayInTimeZone(timeZone, ctx.now());
    const matches = features
      .map((feature) => ({
        feature,
        score: closestName(name, feature.names).score,
        distance: haversineMeters(location, feature.location),
      }))
      .filter((m) => m.score >= SAME_PLACE)
      .sort((a, b) => b.score - a.score || a.distance - b.distance);
    for (const { feature } of matches) {
      const value = feature.tags.opening_hours;
      const openingHours =
        value && parseOsmOpeningHours(value, { location: feature.location, timeZone, date });
      if (openingHours) return { openingHours, osmId: `osm:${feature.ref}` };
    }
    return null;
  } catch (err) {
    // hours are a bonus: a busy map service must not fail the lookup of the place
    ctx.logger.debug('no opening hours from OpenStreetMap', { error: err });
    return null;
  }
}
