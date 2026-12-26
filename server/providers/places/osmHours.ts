/**
 * Opening hours from OpenStreetMap for a place known only by our own name and its coordinates.
 * The Google reference mode uses it, where Google's hours may not be used.
 */
import { haversineMeters } from '../../../shared/engine/geo.ts';
import { todayInTimeZone } from '../../../shared/engine/time.ts';
import type { LatLng, OpeningHours } from '../../../shared/schemas.ts';
import type { ProviderContext } from '../context.ts';
import { ALWAYS_OPEN } from './common.ts';
import { closestName, SAME_NAME, SAME_PLACE, tellingWords } from './nameMatch.ts';
import { parseOsmOpeningHours } from './openingHours.ts';
import { openData } from './openServices.ts';
import { isOutdoors, tagOf, viewbox } from './osmFeature.ts';
import { isBusinessTag } from './osmTypes.ts';
import { splitQuery } from './proximity.ts';
import { timeZoneAt } from './timeZone.ts';

/** The middle of a palace or a park can be this far from the pin at its entrance. */
const SITE_RADIUS_METERS = 250;
/** Farther than this from the pin only a site of that very name is meant, no other branch of a shop. */
const NEAR_METERS = 120;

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
    const called = (words: string) =>
      openData(ctx).nominatimSearch(
        { q: words, viewbox: viewbox(location, SITE_RADIUS_METERS), bounded: '1', limit: '20' },
        'en',
        signal,
      );
    let features = await called(name);
    const telling = features.length === 0 ? tellingWords(name) : undefined;
    if (telling) features = await called(telling);
    const date = forDate ?? todayInTimeZone(timeZone, ctx.now());
    const matches = features
      .map((feature) => ({
        feature,
        score: closestName(name, feature.names).score,
        distance: haversineMeters(location, feature.location),
      }))
      .filter(({ feature, score, distance }) =>
        distance <= NEAR_METERS
          ? score >= SAME_PLACE
          : score >= SAME_NAME && !isBusinessTag(tagOf(feature)?.join('=') ?? ''),
      )
      .sort((a, b) => b.score - a.score || a.distance - b.distance);
    for (const { feature } of matches) {
      const value = feature.tags.opening_hours;
      const openingHours =
        value && parseOsmOpeningHours(value, { location: feature.location, timeZone, date });
      if (openingHours) return { openingHours, osmId: `osm:${feature.ref}` };
    }
    // a square of that very name, where nothing with a door goes by it as well
    const [first] = matches;
    return first?.score === 1 && matches.every(({ feature }) => isOutdoors(feature))
      ? { openingHours: ALWAYS_OPEN, osmId: `osm:${first.feature.ref}` }
      : null;
  } catch (err) {
    // hours are a bonus: a busy map service must not fail the lookup of the place
    ctx.logger.debug('no opening hours from OpenStreetMap', { error: err });
    return null;
  }
}
