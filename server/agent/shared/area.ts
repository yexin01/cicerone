/** A part of the world that a place is expected in, as far as the geocoder tells its borders. */
import { haversineMeters } from '../../../shared/engine/geo.ts';
import type { LatLng } from '../../../shared/schemas.ts';
import { clip } from '../../lib/prompt.ts';
import type { AppDeps, GeocodeResult } from '../../types.ts';

export interface Area {
  name: string;
  /** What kind of thing the geocoder found: `city`, `region`, `country`, `poi`, ... */
  kind?: string;
  /** Its middle; absent when it is so wide that a distance from there says nothing. */
  point?: LatLng;
  has: (at: LatLng) => boolean;
  /** A wide country, which a search all over it has to name. */
  country?: string;
}

/** A town and what lies around it. */
export const NEARBY = 30_000;
/** How far a region reaches when nobody tells its borders. */
const REGION = 150_000;
const WIDE = 300_000;
/** From the middle of the United States to Hawaii and Alaska, but not to Europe. */
const WIDEST = 6_000_000;

export const around = (name: string, point: LatLng, radius: number, kind?: string): Area => ({
  name,
  kind,
  point,
  has: (at) => haversineMeters(point, at) <= radius,
});

/**
 * The borders of a region, an island or a park, whose middle may be a mountain. A town is where its
 * centre is, whatever else belongs to it.
 */
export const bordersOf = (found: GeocodeResult | undefined): GeocodeResult['boundingBox'] =>
  found?.kind === 'city' ? undefined : found?.boundingBox;

export async function findArea(
  { geocoding }: Pick<AppDeps, 'geocoding'>,
  query: string,
  { near, signal }: { near?: LatLng; signal: AbortSignal },
): Promise<Area | undefined> {
  const [hit] = await geocoding.geocode({ query: clip(query, 200), near, limit: 1, signal });
  if (!hit) return undefined;
  const { name, kind, location, boundingBox: box } = hit;
  const country = kind === 'country' ? name : undefined;
  if (!box && country) return { name, kind, country, has: () => true };
  if (!box) return around(name, location, kind === 'region' ? REGION : NEARBY, kind);

  const { south, west, north, east } = box;
  const half = haversineMeters({ lat: south, lng: west }, { lat: north, lng: east }) / 2;
  if (half <= WIDE) return around(name, location, Math.max(NEARBY, half), kind);
  // a box across the date line has its west side east of its east side, or goes all the way round
  const between = (lng: number) => (west <= east ? lng >= west && lng <= east : lng >= west || lng <= east);
  const has = (at: LatLng) =>
    at.lat >= south && at.lat <= north && between(at.lng) && haversineMeters(location, at) <= WIDEST;
  return { name, kind, country, has };
}
