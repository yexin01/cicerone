/**
 * Finding the named places on the map. A match must look like the name (when the provider returns
 * names) and be where the trip, the city or the link says it should be; otherwise the place stays in
 * the list by name only. Names and notes always come from the traveler's material, never the lookup.
 */
import { haversineMeters } from '../../../shared/engine/geo.ts';
import {
  PlaceSummarySchema,
  type ActivityType,
  type ExtractedPlace,
  type LatLng,
  type PlaceSummary,
} from '../../../shared/schemas.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { throwIfAborted } from '../../lib/errors.ts';
import { clip } from '../../lib/prompt.ts';
import { fold, keyWords, squash } from './checks.ts';
import type { Run } from './run.ts';

export interface Seed {
  name: string;
  city?: string;
  category?: ActivityType;
  note?: string;
  location?: LatLng;
  /** `pin` is the spot itself, `area` only where the map was looking. */
  precision?: 'pin' | 'area';
  /** A Google place id from a maps link. */
  placeId?: string;
}

export interface MatchContext {
  near?: LatLng;
  destinationHint?: string;
}

export interface Anchor {
  point: LatLng;
  /** Meters; infinite when the hint is a whole country. */
  radius: number;
}

export interface MatchResult {
  places: ExtractedPlace[];
  matched: number;
  /** A lookup failed or ran out of time: some places may be missing a match for that reason. */
  incomplete: boolean;
}

const NEARBY = 30_000;
const DAY_TRIP = 100_000;
const PIN_RADIUS = 2000;
const AREA_RADIUS = 25_000;
const ALIKE = 0.5;
const CLEARLY_ALIKE = 0.8;

function bigrams(text: string): Map<string, number> {
  const found = new Map<string, number>();
  for (let i = 0; i < text.length - 1; i++) {
    const pair = text.slice(i, i + 2);
    found.set(pair, (found.get(pair) ?? 0) + 1);
  }
  return found;
}

function dice(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const left = bigrams(a);
  let shared = 0;
  for (const [pair, count] of bigrams(b)) shared += Math.min(count, left.get(pair) ?? 0);
  return (2 * shared) / (a.length + b.length - 2);
}

/** 0 to 1: how likely two names mean the same place ("Trevi Fountain", "Fontana di Trevi"). */
export function nameSimilarity(a: string, b: string): number {
  const x = squash(clip(a, 200));
  const y = squash(clip(b, 200));
  if (!x || !y) return 0;
  if (x === y) return 1;
  const left = keyWords(clip(a, 200));
  const right = keyWords(clip(b, 200));
  const shared = left.filter((word) => right.includes(word)).length;
  // how much of each name the other one covers: one shared word of three is alike, not clearly so
  const overlap = (shared / Math.max(1, left.length) + shared / Math.max(1, right.length)) / 2;
  const contained = Math.min(x.length, y.length) >= 5 && (x.includes(y) || y.includes(x)) ? 0.7 : 0;
  return Math.max(overlap, contained, dice(left.join(''), right.join('')));
}

const errorName = (err: unknown) => (err instanceof Error ? err.name : 'unknown');

async function areaOf(run: Run, query: string, signal: AbortSignal): Promise<Anchor | undefined> {
  const [hit] = await run.deps.geocoding.geocode({ query: clip(query, 200), limit: 1, signal });
  if (!hit) return undefined;
  if (hit.kind === 'country') return { point: hit.location, radius: Number.POSITIVE_INFINITY };
  const box = hit.boundingBox;
  const half = box
    ? haversineMeters({ lat: box.south, lng: box.west }, { lat: box.north, lng: box.east }) / 2
    : 0;
  return { point: hit.location, radius: Math.max(NEARBY, half) };
}

interface Areas {
  trip?: Anchor;
  /** The city a seed names, when it is not simply the destination. */
  city(name: string | undefined): Promise<Anchor | undefined>;
}

/** Candidate must fit where the seed, its city or the trip says it should be. */
function fits(found: PlaceSummary, seed: Seed, score: number, trip?: Anchor, city?: Anchor): boolean {
  const at = found.location;
  if (seed.location) {
    if (!at) return false;
    const radius = seed.precision === 'pin' ? PIN_RADIUS : AREA_RADIUS;
    return haversineMeters(seed.location, at) <= radius;
  }
  if (!at) return !trip && !city;
  const from = (anchor: Anchor) => haversineMeters(anchor.point, at);
  if (city) return from(city) <= city.radius && (!trip || from(trip) <= Math.max(DAY_TRIP, trip.radius));
  if (!trip) return true;
  const distance = from(trip);
  // further out is a day trip, which needs a clearly matching name
  return distance <= trip.radius || (distance <= DAY_TRIP && score >= CLEARLY_ALIKE);
}

async function findPlace(run: Run, seed: Seed, areas: Areas, signal: AbortSignal) {
  const { places } = run.deps;
  if (seed.placeId && places.id === 'google') {
    const details = await places.getDetails(seed.placeId, { level: 'basic', nameHint: seed.name, signal });
    if (details) return PlaceSummarySchema.parse(details);
  }
  const named = places.content === 'full';
  const city = seed.location ? undefined : await areas.city(seed.city);
  // without names to compare, only a location can tell a right result from a wrong one
  if (!named && !seed.location && !city && !areas.trip) return undefined;

  const anchor = city ?? areas.trip;
  const near = seed.location ?? anchor?.point;
  const area = seed.city ?? undefined;
  throwIfAborted(run.caller);
  const results = await places.searchText({
    query: clip(area ? `${seed.name}, ${area}` : seed.name, 200),
    near,
    radiusMeters: near ? Math.min(50_000, seed.location ? AREA_RADIUS : NEARBY) : undefined,
    limit: 3,
    signal,
  });

  let best: { place: PlaceSummary; score: number } | undefined;
  for (const place of results.slice(0, 3)) {
    const score = named ? nameSimilarity(seed.name, place.name) : 1;
    if (score < ALIKE || !fits(place, seed, score, areas.trip, city)) continue;
    if (!best || score > best.score) best = { place, score };
  }
  return best?.place;
}

/** Coordinates from a file or link are worth keeping even when nothing matched. */
function unmatched(seed: Seed): ExtractedPlace {
  const { name, city, category, location, precision } = seed;
  const spot =
    location && precision === 'pin'
      ? `At ${location.lat.toFixed(5)}, ${location.lng.toFixed(5)}.`
      : undefined;
  const note = [seed.note, spot].filter(Boolean).join(' ') || undefined;
  return { name, city, category, note };
}

export async function matchSeeds(
  run: Run,
  seeds: readonly Seed[],
  context: MatchContext,
  maxLookups = 25,
): Promise<MatchResult> {
  let incomplete = false;
  if (seeds.length === 0) return { places: [], matched: 0, incomplete };
  // running out of time here keeps the list unmatched rather than losing it
  throwIfAborted(run.caller);
  const signal = AbortSignal.any([run.signal, AbortSignal.timeout(run.limits.matchingMs)]);

  /** A failed lookup keeps the place by name; a departed traveler ends the import. */
  async function attempt<T>(task: () => Promise<T>): Promise<T | undefined> {
    if (signal.aborted) {
      incomplete = true;
      return undefined;
    }
    try {
      return await task();
    } catch (err) {
      if (run.caller.aborted) throw err;
      incomplete = true;
      // only the kind of error: messages can echo what the traveler pasted
      run.deps.logger.debug('import: a place lookup failed', { error: errorName(err) });
      return undefined;
    }
  }

  const hint = context.destinationHint;
  const trip = context.near
    ? { point: context.near, radius: NEARBY }
    : hint
      ? await attempt(() => areaOf(run, hint, signal))
      : undefined;

  const cities = new Map<string, Promise<Anchor | undefined>>();
  const areas: Areas = {
    trip,
    city(name) {
      const key = fold(name ?? '');
      if (!name || !key || fold(hint ?? '').includes(key)) return Promise.resolve(undefined);
      let found = cities.get(key);
      // a handful of cities covers any real list; more would only hammer the geocoder
      if (!found && cities.size < 6) {
        found = attempt(() => areaOf(run, name, signal));
        cities.set(key, found);
      }
      return found ?? Promise.resolve(undefined);
    },
  };

  let matched = 0;
  const places = await mapLimit(
    seeds,
    3,
    async (seed, index): Promise<ExtractedPlace> => {
      const place = index < maxLookups ? await attempt(() => findPlace(run, seed, areas, signal)) : undefined;
      if (!place) return unmatched(seed);
      matched++;
      const { name, city, category, note } = seed;
      return { name, city, category, note, place };
    },
    run.caller,
  );
  return { places, matched, incomplete };
}

/**
 * The place a document's name and address point at, for logistics. `undefined` when the lookup
 * fails or nothing fits: the document's own words are still used.
 */
export async function findAddress(
  run: Run,
  wanted: { name?: string; address?: string; city?: string },
): Promise<PlaceSummary | undefined> {
  const label = wanted.name ?? wanted.address;
  if (!label) return undefined;
  throwIfAborted(run.caller);
  const signal = AbortSignal.any([run.signal, AbortSignal.timeout(run.limits.matchingMs)]);
  const { places } = run.deps;
  try {
    const trip = wanted.city ? await areaOf(run, wanted.city, signal) : undefined;
    const named = places.content === 'full' && wanted.name !== undefined;
    if (!named && !trip) return undefined;
    throwIfAborted(run.caller);
    const context = wanted.name ? (wanted.address ?? wanted.city) : wanted.city;
    const results = await places.searchText({
      query: clip([label, context].filter(Boolean).join(', '), 200),
      near: trip?.point,
      radiusMeters: trip ? NEARBY : undefined,
      limit: 3,
      signal,
    });
    return results.find(
      (place) =>
        (!named || nameSimilarity(label, place.name) >= ALIKE) &&
        fits(place, { name: label }, CLEARLY_ALIKE, trip),
    );
  } catch (err) {
    if (run.caller.aborted) throw err;
    run.deps.logger.debug('import: an address lookup failed', { error: errorName(err) });
    return undefined;
  }
}
