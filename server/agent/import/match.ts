/**
 * Finding the named places on the map. A match must look like the name (when the provider returns
 * names) and be where its link, its own town or the trip says it should be; otherwise the place stays
 * in the list by name only. Names and notes always come from the traveler's material, never the lookup.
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
  /** Where the trip was planned. */
  near?: LatLng;
  destinationHint?: string;
}

export interface MatchResult {
  places: ExtractedPlace[];
  matched: number;
  /** A lookup failed or ran out of time: some places may be missing a match for that reason. */
  incomplete: boolean;
  /** Places nobody looked for, because the list is longer than `MAX_LOOKUPS`. */
  untried: number;
}

/** One import looks up this many places: map services are shared, and some are paid for by the search. */
export const MAX_LOOKUPS = 25;

const NEARBY = 30_000;
const DAY_TRIP = 100_000;
/** How far a region reaches when nobody tells its borders. */
const REGION = 150_000;
const WIDE = 300_000;
/** From the middle of the United States to Hawaii and Alaska, but not to Europe. */
const WIDEST = 6_000_000;
/** Two maps put the same place within this distance. */
const PIN_RADIUS = 500;
/** The same when no name comes back to compare: hardly further than next door. */
const BLIND_PIN_RADIUS = 150;
const AREA_RADIUS = 25_000;
const CLEARLY_ALIKE = 0.8;
/** Asking for one or two results tells the providers a name is being looked up, not a category. */
const NAME_LOOKUP = 2;
/** A handful of towns covers any real list; more would only hammer the geocoder. */
const MAX_TOWNS = 12;

const errorName = (err: unknown) => (err instanceof Error ? err.name : 'unknown');

/* Where to look --------------------------------------------------------------------------------- */

/** A part of the world a place is expected in. */
interface Area {
  name: string;
  /** What kind of thing the geocoder found: `city`, `region`, `country`, `poi`, ... */
  kind?: string;
  /** Its middle; absent when it is so wide that a distance from there says nothing. */
  point?: LatLng;
  has: (at: LatLng) => boolean;
  /** A wide country, which a search all over it has to name. */
  country?: string;
}

interface Where {
  /** Where to look for one place: its own town, or else the trip. */
  areas: readonly Area[];
  trip: readonly Area[];
}

const around = (name: string, point: LatLng, radius: number, kind?: string): Area => ({
  name,
  kind,
  point,
  has: (at) => haversineMeters(point, at) <= radius,
});

async function areaOf(
  run: Run,
  query: string,
  signal: AbortSignal,
  near?: LatLng,
): Promise<Area | undefined> {
  const [hit] = await run.deps.geocoding.geocode({ query: clip(query, 200), near, limit: 1, signal });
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

/** "Rome, Florence and Venice" is several places, "Trinidad and Tobago" is one, "Rome, Italy" too. */
const JOINED = /\s*(?:[;&+/→]|->|\band\b|\bthen\b)\s*|\s+[-–—]\s+/i;
const townsIn = (destination: string) =>
  destination
    .split(JOINED)
    .flatMap((part) => part.split(','))
    .map((part) => part.trim())
    .filter(Boolean);

/** Where the trip goes, as far as its name and the point it was planned around tell. */
async function tripAreas(
  { near, destinationHint: hint = '' }: MatchContext,
  find: (query: string) => Promise<Area | undefined>,
): Promise<Area[]> {
  const planned = near ? [around(hint.split(',')[0] ?? '', near, NEARBY)] : [];
  if (!hint.trim()) return planned;
  // a namesake somewhere else must not replace the point the trip was planned around
  const agrees = ({ has, point }: Area) =>
    !near || has(near) || (point !== undefined && haversineMeters(point, near) <= DAY_TRIP);

  const whole = await find(hint);
  if (whole && agrees(whole) && (!JOINED.test(hint) || fold(whole.name) === fold(hint))) return [whole];
  const towns = townsIn(hint).slice(0, 5);
  if (towns.length < 2) return planned;
  const found = (await Promise.all(towns.map(find))).filter((area) => area !== undefined);
  return found.some(agrees) ? found : planned;
}

/** At most `max` of them, in their own order: those closest to the trip, or the first without one. */
export function closest(seeds: readonly Seed[], near: LatLng | undefined, max: number): readonly Seed[] {
  if (seeds.length <= max || !near) return seeds.slice(0, max);
  // a place that does not say where it is may well be on the way
  const ranked = seeds.map((seed) => ({
    seed,
    away: seed.location ? haversineMeters(near, seed.location) : DAY_TRIP,
  }));
  const kept = new Set(
    ranked
      .sort((a, b) => a.away - b.away)
      .slice(0, max)
      .map(({ seed }) => seed),
  );
  return seeds.filter((seed) => kept.has(seed));
}

/* Is it the place ------------------------------------------------------------------------------- */

const BUSINESS =
  /restaurant|food|caf[eé]|coffee|(?:^|_)(?:bar|pub|inn)(?:_|$)|bakery|ice_cream|shop|store|super_?market|night_?club|lodging|hotel|hostel|guest_?house|apartment/i;

/** One of many of its name: a restaurant, a shop, a hotel. A sight is known by its name alone. */
const isBusiness = (seed: Seed, place: PlaceSummary) =>
  ['food', 'nightlife', 'shopping'].includes(seed.category ?? '') ||
  BUSINESS.test(place.primaryType ?? place.types?.[0] ?? '');

const isIn = (areas: readonly Area[], at: LatLng) => areas.some(({ has }) => has(at));

/** Whether the found place is in the town the source names, or else where the trip goes. */
function fits(seed: Seed, place: PlaceSummary, at: LatLng, score: number, { areas, trip }: Where): boolean {
  // towns share names: its address can name the town meant when another one was looked up
  const said = seed.city && ` ${fold(place.address ?? '')} `.includes(` ${fold(seed.city)} `);
  if (said && (trip.length === 0 || isIn(trip, at))) return true;
  // a town has one restaurant of that name, a whole country has many
  const narrow = areas.filter(({ point }) => point !== undefined);
  if (isBusiness(seed, place)) return isIn(narrow, at);
  if (isIn(areas, at)) return true;
  // further out is a day trip; and with nowhere to look, the name alone has to do
  const dayTrip = ({ point }: Area) => point !== undefined && haversineMeters(point, at) <= DAY_TRIP;
  return score >= CLEARLY_ALIKE && (areas.length === 0 || (!seed.city && areas.some(dayTrip)));
}

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
/** Names in these scripts can only be compared with an answer written in the same one. */
const SCRIPTS: readonly [script: RegExp, language: string][] = [
  [KANA, 'ja'],
  [/\p{Script=Hangul}/u, 'ko'],
  [/\p{Script=Han}/u, 'zh'],
  [/\p{Script=Cyrillic}/u, 'ru'],
  [/\p{Script=Greek}/u, 'el'],
  [/\p{Script=Arabic}/u, 'ar'],
  [/\p{Script=Hebrew}/u, 'he'],
  [/\p{Script=Thai}/u, 'th'],
];
const scriptOf = (name: string) => SCRIPTS.find(([script]) => script.test(name))?.[1];

/** "Fushimi Inari (伏見稲荷大社)" goes by either name; the first is the one to search for. */
function namesOf(name: string): [string, ...string[]] {
  const [, main, other] = /^([^(（]{2,}?)\s*[(（]([^()（）]{2,})[)）]\s*$/.exec(name) ?? [];
  // in the same script it is a branch or a remark, which a search should see
  return main && other && scriptOf(main) !== scriptOf(other) ? [main, other, name] : [name];
}

async function findPlace(
  run: Run,
  seed: Seed,
  where: Where,
  languageCode: string | undefined,
  signal: AbortSignal,
): Promise<PlaceSummary | undefined> {
  const { places } = run.deps;
  const { areas } = where;
  const { location: pin, precision } = seed;
  const named = places.content === 'full';
  // without names to compare, only a location can tell a right result from a wrong one
  if (!named && !pin && areas.length === 0) return undefined;

  const names = namesOf(seed.name);
  const only = areas.length === 1 ? areas[0] : undefined;
  const town = seed.city ?? only?.country;
  const exact = named ? PIN_RADIUS : BLIND_PIN_RADIUS;
  // a radius is a hard limit to the providers: only a spot from a link or file justifies one, or
  // day trips would never come back
  const reach = pin && (precision === 'pin' ? exact : AREA_RADIUS);
  throwIfAborted(run.caller);
  const results = await places.searchText({
    // providers read what follows a comma as the town, which helps only while there is no other
    query: clip(town ? `${names[0].replace(/\s*,\s*/g, ' ')}, ${town}` : names[0], 200),
    near: pin ?? only?.point,
    radiusMeters: reach,
    limit: NAME_LOOKUP,
    languageCode,
    signal,
  });

  // OpenStreetMap results were compared with every name they go by, of which only one comes back
  const least = places.id === 'osm' ? SAME_PLACE : 0;
  return (
    results
      // without names there is nothing to compare, so only the best hit of a by-name search counts
      .slice(0, named || precision === 'pin' ? NAME_LOOKUP : 1)
      .flatMap((place) => {
        const at = place.location;
        if (!at) return [];
        const score = named ? Math.max(least, ...names.map((name) => nameSimilarity(name, place.name))) : 1;
        const away = pin ? haversineMeters(pin, at) : 0;
        const right = reach ? away <= reach : fits(seed, place, at, score, where);
        return right && score >= SAME_PLACE ? [{ place, score, away }] : [];
      })
      .sort((a, b) => b.score - a.score || a.away - b.away)[0]?.place
  );
}

/** A pin from a file or link stays with the place even when nothing matched. */
function unmatched(seed: Seed): ExtractedPlace {
  const { name, city, category, note, location, precision } = seed;
  return { name, city, category, note, ...(precision === 'pin' ? { location } : { around: location }) };
}

/** "Colosseum" and "Colosseo" found at the same place are one entry. */
function withoutTwins(places: readonly ExtractedPlace[]): ExtractedPlace[] {
  const kept: ExtractedPlace[] = [];
  for (const entry of places) {
    const twin = kept.find(
      ({ name, place }) =>
        place && place.id === entry.place?.id && nameSimilarity(name, entry.name) >= SAME_PLACE,
    );
    if (twin) twin.note ??= entry.note;
    else kept.push(entry);
  }
  return kept;
}

export async function matchSeeds(
  run: Run,
  seeds: readonly Seed[],
  context: MatchContext,
): Promise<MatchResult> {
  let incomplete = false;
  if (seeds.length === 0) return { places: [], matched: 0, incomplete, untried: 0 };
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

  const find = (query: string) => attempt(() => areaOf(run, query, signal, context.near));
  const trip = seeds.every((seed) => seed.location) ? [] : await tripAreas(context, find);

  async function findTown(name: string): Promise<Area | undefined> {
    // Paris in a trip to the United States is the one in Texas
    const country = trip.length === 1 ? trip[0]?.country : undefined;
    const town = country && (await find(`${name}, ${country}`));
    return town && ['city', 'region'].includes(town.kind ?? '') ? town : find(name);
  }
  const towns = new Map<string, Promise<Area | undefined>>();
  /** The town a place is said to be in, wherever the trip goes; the trip when none is said. */
  async function whereIs(seed: Seed): Promise<Where> {
    const key = fold(seed.city ?? '');
    if (seed.location || !seed.city || !key) return { areas: trip, trip };
    const home = trip.filter((area) => fold(area.name) === key);
    if (home.length > 0) return { areas: home, trip };
    let looking = towns.get(key);
    if (!looking && towns.size < MAX_TOWNS) {
      looking = findTown(seed.city);
      towns.set(key, looking);
    }
    const town = await looking;
    return { areas: town ? [town] : trip, trip };
  }

  // characters both write may be Chinese or Japanese: the other names of the import tell
  const japanese = seeds.some((seed) => KANA.test(seed.name));
  function languageOf(name: string): string | undefined {
    const language = scriptOf(namesOf(name)[0]);
    return language === 'zh' && japanese ? 'ja' : language;
  }

  // a Google id from a link is the place itself, for Google
  const idOf = (seed: Seed) => (run.deps.places.id === 'google' ? seed.placeId : undefined);

  async function locate(seed: Seed): Promise<PlaceSummary | undefined> {
    const id = idOf(seed);
    if (id) {
      const details = await run.deps.places.getDetails(id, { level: 'basic', nameHint: seed.name, signal });
      if (details) return PlaceSummarySchema.parse(details);
    }
    if (seed.unnamed) return undefined;
    return findPlace(run, seed, await whereIs(seed), languageOf(seed.name), signal);
  }

  const searchable = seeds.filter((seed) => !seed.unnamed || idOf(seed));
  const wanted = new Set(closest(searchable, context.near, MAX_LOOKUPS));
  const looked = await mapLimit(
    seeds,
    3,
    async (seed): Promise<ExtractedPlace> => {
      const place = wanted.has(seed) ? await attempt(() => locate(seed)) : undefined;
      if (!place) return unmatched(seed);
      const { name, city, category, note } = seed;
      return { name, city, category, note, place };
    },
    run.caller,
  );
  const places = withoutTwins(looked);
  const matched = places.filter(({ place }) => place).length;
  return { places, matched, incomplete, untried: searchable.length - wanted.size };
}

/* Where a stay is ------------------------------------------------------------------------------- */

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
    const town = wanted.city ? await areaOf(run, wanted.city, signal) : undefined;
    const named = places.content === 'full' && wanted.name !== undefined;
    if (!named && !town) return undefined;
    throwIfAborted(run.caller);
    const context = wanted.name ? (wanted.address ?? wanted.city) : wanted.city;
    const results = await places.searchText({
      query: clip([label, context].filter(Boolean).join(', '), 200),
      near: town?.point,
      limit: 3,
      signal,
    });
    return results
      .slice(0, named ? 3 : 1)
      .find(
        (place) =>
          couldBeAStay(place) &&
          (!named || nameSimilarity(label, place.name) >= SAME_PLACE) &&
          (!town || (place.location !== undefined && town.has(place.location))),
      );
  } catch (err) {
    if (run.caller.aborted) throw err;
    run.deps.logger.debug('import: an address lookup failed', { error: errorName(err) });
    return undefined;
  }
}
