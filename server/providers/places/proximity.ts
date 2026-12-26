/**
 * Is a search result where the caller meant? Guards against the namesake in another city: the
 * most common way a fuzzy search turns a suggestion into the wrong real place.
 */
import { haversineMeters } from '../../../shared/engine/geo.ts';
import type { LatLng } from '../../../shared/schemas.ts';
import { normalizeName } from './nameMatch.ts';

/** Farther than this from `near`, a result must be in an area the query names. */
export const FAR_METERS = 150_000;
/** Farther than this, a matching area name is a namesake ("Vienna, Virginia"), not a day trip. */
export const MAX_METERS = 2_000_000;

/** Area words too common to identify an area on their own. */
const VAGUE = new Set(
  'san santa saint new los las north south east west old town city coast island islands lake bay'.split(' '),
);

/** "Uffizi Gallery, Florence, Italy" -> name "Uffizi Gallery", area "Florence", region "Italy". */
export function splitQuery(query: string): { name: string; area?: string; region?: string } {
  const [name = '', ...context] = query
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return { name, area: context[0], region: context.length > 1 ? context.at(-1) : undefined };
}

/** Whether one of `areas` is the one asked for. */
export function areaMatches(area: string, areas: readonly (string | undefined)[]): boolean {
  const haystack = new Set(areas.flatMap((a) => (a ? normalizeName(a).split(' ') : [])));
  const wanted = normalizeName(area).split(' ').filter(Boolean);
  const telling = wanted.filter((word) => word.length >= 3 && !VAGUE.has(word));
  if (telling.length === 0) return wanted.length > 0 && wanted.every((word) => haystack.has(word));
  return telling.some((word) => haystack.has(word));
}

/** English name of a country code, so "Japan" matches a result that only carries `JP`. */
export function countryName(code: string | undefined): string | undefined {
  if (!code || !/^[a-z]{2}$/i.test(code)) return undefined;
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code.toUpperCase());
  } catch {
    return undefined;
  }
}

export function isPlausibleMatch(
  result: {
    location: LatLng;
    /** Names of the areas the result lies in; omit when the provider tells none. */
    areas?: readonly (string | undefined)[];
  },
  search: {
    query: string;
    near?: LatLng;
    radiusMeters?: number;
    /** Looking for one named place: without `near`, the named area has to fit. */
    verifying?: boolean;
  },
): boolean {
  const { area, region } = splitQuery(search.query);
  if (search.near) {
    const distance = haversineMeters(search.near, result.location);
    if (search.radiusMeters) return distance <= search.radiusMeters;
    if (distance <= FAR_METERS) return true;
    if (!area || distance > MAX_METERS) return false;
  } else if (!area || !search.verifying) {
    return true;
  }
  if (result.areas === undefined) return true;
  // "..., Vienna, Austria" also has to be in Austria; short forms like "OR" are not checked
  const regionFits = !region || region.length <= 3 || areaMatches(region, result.areas);
  return areaMatches(area, result.areas) && regionFits;
}

/** The box around a circle, clamped to valid coordinates. */
export function boxAround(center: LatLng, radiusMeters: number) {
  const latDelta = radiusMeters / 111_320;
  const lngDelta = latDelta / Math.max(0.01, Math.cos((center.lat * Math.PI) / 180));
  const clamp = (value: number, limit: number) => Number(Math.min(limit, Math.max(-limit, value)).toFixed(6));
  return {
    south: clamp(center.lat - latDelta, 90),
    west: clamp(center.lng - lngDelta, 180),
    north: clamp(center.lat + latDelta, 90),
    east: clamp(center.lng + lngDelta, 180),
  };
}
