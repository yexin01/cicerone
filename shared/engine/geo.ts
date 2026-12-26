/** Distances, encoded polylines and honest travel estimates for when no router is available. */

import type { LatLng, TransportOption, TravelMode } from '../schemas.ts';

/** Mean Earth radius (IUGG). */
const EARTH_RADIUS_METERS = 6_371_008.8;

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
const toDegrees = (radians: number) => (radians * 180) / Math.PI;

export interface Bounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

export function haversineMeters(a: LatLng, b: LatLng): number {
  const latDelta = toRadians(b.lat - a.lat);
  const lngDelta = toRadians(b.lng - a.lng);
  const h =
    Math.sin(latDelta / 2) ** 2 +
    Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(lngDelta / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

const isFinitePoint = (p: LatLng) => Number.isFinite(p.lat) && Number.isFinite(p.lng);

/** Plain min/max box (`west <= east`); it does not try to wrap around the antimeridian. */
export function boundsOf(points: ReadonlyArray<LatLng>): Bounds | null {
  let bounds: Bounds | null = null;
  for (const p of points) {
    if (!isFinitePoint(p)) continue;
    bounds = bounds
      ? {
          south: Math.min(bounds.south, p.lat),
          west: Math.min(bounds.west, p.lng),
          north: Math.max(bounds.north, p.lat),
          east: Math.max(bounds.east, p.lng),
        }
      : { south: p.lat, west: p.lng, north: p.lat, east: p.lng };
  }
  return bounds;
}

/** Geographic centre on the sphere, so points either side of the antimeridian average correctly. */
export function centroid(points: ReadonlyArray<LatLng>): LatLng | null {
  let x = 0;
  let y = 0;
  let z = 0;
  let first: LatLng | null = null;
  for (const p of points) {
    if (!isFinitePoint(p)) continue;
    first ??= p;
    const lat = toRadians(p.lat);
    const lng = toRadians(p.lng);
    x += Math.cos(lat) * Math.cos(lng);
    y += Math.cos(lat) * Math.sin(lng);
    z += Math.sin(lat);
  }
  if (!first) return null;
  // Antipodal points cancel out; there is no meaningful centre then.
  if (Math.hypot(x, y, z) < 1e-9) return { lat: first.lat, lng: first.lng };
  return { lat: toDegrees(Math.atan2(z, Math.hypot(x, y))), lng: toDegrees(Math.atan2(y, x)) };
}

/* ------------------------------------------------------------------ */
/* Google encoded polyline algorithm                                   */
/* ------------------------------------------------------------------ */

/** Truncated or corrupt input yields the points decoded up to that position. */
export function decodePolyline(encoded: string, precision = 5): LatLng[] {
  const factor = 10 ** precision;
  const points: LatLng[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  // Arithmetic rather than bit shifts, so precision 6 and above cannot overflow 32 bits.
  const nextDelta = (): number | null => {
    let result = 0;
    let scale = 1;
    while (index < encoded.length) {
      const chunk = encoded.charCodeAt(index++) - 63;
      if (chunk < 0 || chunk > 63) return null;
      result += (chunk % 32) * scale;
      if (chunk < 32) return result % 2 === 1 ? -(result + 1) / 2 : result / 2;
      scale *= 32;
    }
    return null;
  };

  while (index < encoded.length) {
    const latDelta = nextDelta();
    const lngDelta = nextDelta();
    if (latDelta === null || lngDelta === null) break;
    lat += latDelta;
    lng += lngDelta;
    points.push({ lat: lat / factor, lng: lng / factor });
  }
  return points;
}

function encodeDelta(value: number): string {
  let rest = value < 0 ? -2 * value - 1 : 2 * value;
  let out = '';
  while (rest >= 32) {
    out += String.fromCharCode(32 + (rest % 32) + 63);
    rest = Math.floor(rest / 32);
  }
  return out + String.fromCharCode(rest + 63);
}

export function encodePolyline(points: ReadonlyArray<LatLng>, precision = 5): string {
  const factor = 10 ** precision;
  let previousLat = 0;
  let previousLng = 0;
  let out = '';
  for (const p of points) {
    // Rounding the absolute value before taking the difference keeps errors from accumulating.
    const lat = Math.round(p.lat * factor);
    const lng = Math.round(p.lng * factor);
    out += encodeDelta(lat - previousLat) + encodeDelta(lng - previousLng);
    previousLat = lat;
    previousLng = lng;
  }
  return out;
}

/**
 * The same way with fewer points, none of the left-out ones further than `toleranceMeters` from it
 * (Ramer-Douglas-Peucker, without recursion). Both ends stay.
 */
export function simplifyPath(points: readonly LatLng[], toleranceMeters: number): LatLng[] {
  const origin = points[0];
  if (!origin || points.length < 3) return [...points];
  // flat metres around the start: exact enough for the few metres that decide here
  const east = Math.cos(toRadians(origin.lat));
  const flat = points.map((p) => ({
    x: toRadians(p.lng - origin.lng) * east * EARTH_RADIUS_METERS,
    y: toRadians(p.lat - origin.lat) * EARTH_RADIUS_METERS,
  }));
  type Flat = (typeof flat)[number];
  const at = (i: number) => flat[i] as Flat;
  const kept = new Set([0, points.length - 1]);
  const todo: [number, number][] = [[0, points.length - 1]];
  for (let span = todo.pop(); span; span = todo.pop()) {
    const [first, last] = span;
    const a = at(first);
    const along = { x: at(last).x - a.x, y: at(last).y - a.y };
    const square = along.x ** 2 + along.y ** 2;
    let worst = toleranceMeters ** 2;
    let bend = -1;
    for (let i = first + 1; i < last; i++) {
      const p = { x: at(i).x - a.x, y: at(i).y - a.y };
      // the nearest point of the stretch, which is its start when the way returns to it
      const t = square === 0 ? 0 : Math.min(1, Math.max(0, (p.x * along.x + p.y * along.y) / square));
      const off = (p.x - t * along.x) ** 2 + (p.y - t * along.y) ** 2;
      if (off > worst) [worst, bend] = [off, i];
    }
    if (bend < 0) continue;
    kept.add(bend);
    todo.push([first, bend], [bend, last]);
  }
  return points.filter((_, i) => kept.has(i));
}

/* ------------------------------------------------------------------ */
/* Travel estimates                                                    */
/* ------------------------------------------------------------------ */

interface TravelProfile {
  /** Street distance divided by straight-line distance. */
  detour: number;
  /** Door-to-door urban speed for the first `urbanMeters`. */
  urbanKmh: number;
  /** Speed beyond the urban stretch (regional trains, highways). */
  regionalKmh: number;
  /** Waiting, parking, unlocking a bike, hailing a ride. */
  overheadMinutes: number;
}

const URBAN_METERS = 15_000;

export const TRAVEL_PROFILES: Readonly<Record<TravelMode, TravelProfile>> = {
  walk: { detour: 1.3, urbanKmh: 4.8, regionalKmh: 4.8, overheadMinutes: 0 },
  bicycle: { detour: 1.3, urbanKmh: 14, regionalKmh: 16, overheadMinutes: 3 },
  transit: { detour: 1.35, urbanKmh: 18, regionalKmh: 55, overheadMinutes: 8 },
  drive: { detour: 1.4, urbanKmh: 22, regionalKmh: 70, overheadMinutes: 6 },
};

/** Estimate from a straight-line distance. `distanceMeters` in the result includes the detour. */
export function estimateTravel(
  mode: TravelMode,
  meters: number,
): { durationMinutes: number; distanceMeters: number } {
  if (!Number.isFinite(meters) || meters <= 0) return { durationMinutes: 0, distanceMeters: 0 };
  const profile = TRAVEL_PROFILES[mode];
  const distance = meters * profile.detour;
  const urban = Math.min(distance, URBAN_METERS);
  const minutes =
    profile.overheadMinutes +
    (urban / (profile.urbanKmh * 1000)) * 60 +
    ((distance - urban) / (profile.regionalKmh * 1000)) * 60;
  return { durationMinutes: Math.max(1, Math.round(minutes)), distanceMeters: Math.round(distance) };
}

const MODE_LABELS: Readonly<Record<TravelMode, string>> = {
  walk: 'Walk',
  transit: 'Public transport',
  drive: 'Car or taxi',
  bicycle: 'Bicycle',
};

/**
 * Estimated options between two points, marked `source: 'estimate'`. Only walking and cycling get a
 * cost (free): fares are never guessed, so `currency` and `travelers` are accepted but unused.
 */
export function estimateLegOptions(
  from: LatLng,
  to: LatLng,
  opts: { modes?: TravelMode[]; currency?: string; travelers?: number } = {},
): TransportOption[] {
  const meters = haversineMeters(from, to);
  const modes = opts.modes?.length ? [...new Set(opts.modes)] : (['walk', 'transit', 'drive'] as const);
  return modes.map((mode) => ({
    id: mode,
    mode,
    label: MODE_LABELS[mode],
    ...estimateTravel(mode, meters),
    ...(mode === 'walk' || mode === 'bicycle' ? { cost: 0 } : {}),
    source: 'estimate' as const,
  }));
}
