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
import { nameSimilarity, SAME_PLACE } from '../../providers/places/nameMatch.ts';
import { fold } from './checks.ts';
import type { Run } from './run.ts';

export interface Seed {
  name: string;
  /** The source gave no name: `name` is our own words for it, and nothing to search for. */
  unnamed?: true;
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
const CLEARLY_ALIKE = 0.8;
/** Asking for one or two results tells the providers a name is being looked up, not a category. */
const NAME_LOOKUP = 2;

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
  if (seed.unnamed) return undefined;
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
    // a radius is a hard limit to the providers: only a spot from a link or file justifies one,
    // or day trips would never come back
    radiusMeters: seed.location ? (seed.precision === 'pin' ? PIN_RADIUS : AREA_RADIUS) : undefined,
    limit: NAME_LOOKUP,
    signal,
  });

  let best: { place: PlaceSummary; score: number } | undefined;
  // without names there is nothing to compare, so only the best hit of a by-name search counts
  for (const place of results.slice(0, named ? NAME_LOOKUP : 1)) {
    const score = named ? nameSimilarity(seed.name, place.name) : 1;
    if (score < SAME_PLACE || !fits(place, seed, score, areas.trip, city)) continue;
    if (!best || score > best.score) best = { place, score };
  }
  return best?.place;
}

/** A pin from a file or link stays with the place even when nothing matched. */
function unmatched(seed: Seed): ExtractedPlace {
  const { name, city, category, note, location, precision } = seed;
  return { name, city, category, note, ...(location && precision === 'pin' ? { location } : {}) };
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

const LODGING = /lodging|hotel|hostel|motel|guest_?house|bed_and_breakfast|resort|apartment/i;
const NOT_A_BED =
  /church|worship|mosque|temple|synagogue|museum|gallery|restaurant|caf[eé]|^bar$|food|store|shop|market|^park$|beach|zoo|monument|castle|theat|nightclub|station|airport/i;

/** A hotel named after a church or a square must not be located at the church or the square. */
const couldBeAStay = (place: PlaceSummary) => {
  const types = place.types ?? [];
  return types.some((t) => LODGING.test(t)) || !types.some((t) => NOT_A_BED.test(t));
};

/**
 * Where the stay a document names is. `undefined` when the lookup fails or nothing fits: the
 * document's own words are still used.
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
      limit: 3,
      signal,
    });
    return results
      .slice(0, named ? 3 : 1)
      .find(
        (place) =>
          couldBeAStay(place) &&
          (!named || nameSimilarity(label, place.name) >= SAME_PLACE) &&
          fits(place, { name: label }, CLEARLY_ALIKE, trip),
      );
  } catch (err) {
    if (run.caller.aborted) throw err;
    run.deps.logger.debug('import: an address lookup failed', { error: errorName(err) });
    return undefined;
  }
}
