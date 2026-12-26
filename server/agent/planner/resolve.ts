/**
 * Matching a proposed name to a real place. A result is accepted when it lies in the destination
 * and, if the provider returns names, when the name is recognisably the one we asked for.
 */
import { haversineMeters } from '../../../shared/engine/index.ts';
import {
  LatLngSchema,
  type ActivityType,
  type LatLng,
  type PlaceDetails,
  type PlaceRef,
  type PlaceSummary,
  type TripLogistics,
} from '../../../shared/schemas.ts';
import type { AppDeps, PlaceDetailLevel } from '../../types.ts';
import {
  CITY_RADIUS_METERS,
  townLocator,
  type Area,
  type Destination,
  type FindArea,
  type LocateTown,
} from './areas.ts';
import { attempt, busyClock, type LookupOptions } from './async.ts';
import type { PinnedPlace } from './context.ts';
import { CAPS } from './limits.ts';
import { isVagueName, matchNames, nameKey, words, type NameMatch } from './text.ts';

export interface PlaceQuery {
  /** The stop's own name. */
  name: string;
  /** What to search for, e.g. "Uffizi Gallery, Florence". */
  query: string;
  /** What signs there call it, e.g. "Galleria degli Uffizi". */
  localName?: string;
  area: Area;
  /** The area is a pin on the very place, and not where to look for it. */
  isPin?: boolean;
  /** Planned date of the visit, for date-specific opening hours. */
  date?: string;
  /** Words shared by everything in the area, which identify no particular place. */
  ignore?: ReadonlySet<string>;
  /** What the stop is meant to be, so that a restaurant is not taken for the monument it names. */
  type?: ActivityType;
  /** Known to be this place: it is read, not searched for. */
  placeId?: string;
}

export type Resolution =
  | {
      status: 'matched';
      place: PlaceSummary;
      details: PlaceDetails | null;
      /**
       * `verified`: name and place agree. `ambiguous`: a local answer whose name could not be
       * compared (another script). `located`: the provider gives no names at all (Google strict
       * mode), so only the position and kind were checked.
       */
      confidence: 'verified' | 'ambiguous' | 'located';
    }
  | { status: 'closed_permanently'; place: PlaceSummary }
  /** Only found outside the destination. */
  | { status: 'elsewhere' }
  /** `at`: where it is, though no place was found there. */
  | { status: 'not_found'; at?: LatLng }
  /** The places service failed, timed out or is being left alone after repeated failures. */
  | { status: 'failed'; at?: LatLng };

export interface Resolver {
  resolve(query: PlaceQuery): Promise<Resolution>;
  /** `undefined` when the lookup failed, `null` when the provider does not know the id. */
  details(
    placeId: string,
    nameHint: string,
    date?: string,
    level?: PlaceDetailLevel,
  ): Promise<PlaceDetails | null | undefined>;
  /** A head start for many `details`: read together, where the provider can. */
  prefetch(placeIds: readonly string[]): Promise<void>;
  /** How many lookups could not be completed. */
  failures(): number;
}

/**
 * A Google hotel's position as the provider gives it now; absent when it was not read. Stored hotel
 * coordinates expire like any other, so whatever dates the trip has to read them too.
 */
export async function readStay(
  deps: AppDeps,
  resolver: Resolver,
  stay: TripLogistics['accommodation'],
): Promise<LatLng | undefined> {
  if (stay.place?.provider !== 'google' || deps.places.id !== 'google') return undefined;
  const details = await resolver.details(stay.place.id, stay.name, undefined, 'basic');
  return LatLngSchema.safeParse(details?.location).data;
}

/** Every town has these, so one of the right name far away is most likely another one. */
const LOCAL_TYPES: ReadonlySet<ActivityType> = new Set(['food', 'nightlife', 'shopping']);
const isLocal = (type: ActivityType | undefined) => type !== undefined && LOCAL_TYPES.has(type);

type Located = Pick<PlaceSummary, 'location'>;

const metersFrom = ({ center }: Area, { location }: Located) =>
  center && location ? haversineMeters(center, location) : 0;

function insideArea({ area, type }: Pick<PlaceQuery, 'area' | 'type'>, place: Located): boolean {
  const reach = isLocal(type) ? (area.localMeters ?? area.radiusMeters) : area.radiusMeters;
  return metersFrom(area, place) <= reach;
}

/** Of two places with the name asked for, the one in town is meant and not the one on a day trip. */
const FAR_PENALTY = 0.2;

/** Compares the found name with each one that the stop goes by, keeping the best. */
function compare({ name, query, localName, ignore }: PlaceQuery, found: string): NameMatch {
  const names = [name, query.split(',')[0] ?? query, ...(localName ? [localName] : [])];
  const matches = names.map((wanted) => matchNames(wanted, found, ignore));
  return {
    score: Math.max(...matches.map((m) => m.score)),
    match: matches.some((m) => m.match),
    whole: matches.some((m) => m.whole),
    incomparable: matches.every((m) => m.incomparable),
  };
}

/**
 * Words of a place's types: `bar` is in `wine_bar` and `amenity=bar`, but not in `barber_shop`, and
 * `pub` is not in `public_bath`.
 */
export const kindWords = (list: string) => new RegExp(`(?<![a-z])(?:${list})(?![a-z])`, 'i');

const EATING = kindWords(
  'restaurant|food|cafe|cafeteria|coffee|bar|pub|gastropub|bakery|meal|market|ice_cream|winery|brewery',
);
const SEEING = kindWords(
  'attraction|museum|gallery|landmark|church|temple|shrine|park|market|neighbou?rhood',
);
const SELLING = kindWords('shop|shopping|shopping_mall|store|mall');

/**
 * A shared word is not enough across kinds: "Armando al Pantheon" (a restaurant) and the Pantheon
 * are different places.
 */
function wrongKind(query: PlaceQuery, place: PlaceSummary, whole: boolean): boolean {
  const types = place.types ?? [];
  if (types.length === 0 || !query.type || whole) return false;
  const is = (kind: RegExp) => types.some((t) => kind.test(t));
  if (query.type === 'food') return !is(EATING);
  if (query.type === 'shopping' && is(SELLING)) return false;
  return is(EATING) && !is(SEEING) && query.type !== 'nightlife' && query.type !== 'custom';
}

type Picked = { place: PlaceSummary; confidence: 'verified' | 'ambiguous' | 'located' } | 'elsewhere' | null;

export function pickPlace(results: PlaceSummary[], query: PlaceQuery, content: 'full' | 'reference'): Picked {
  // one impossible position would make the finished plan invalid
  const located = results.filter((r) => LatLngSchema.safeParse(r.location).success);
  const inside = located.filter((r) => insideArea(query, r));
  if (content === 'reference') {
    // the name only echoes our own label, so position, and the kind when given, is all there is to check
    const fitting = inside.find((place) => !wrongKind(query, place, false));
    if (fitting) return { place: fitting, confidence: 'located' };
    return inside.length === 0 && located.length > 0 ? 'elsewhere' : null;
  }
  const scored = located.map((place) => {
    const names = compare(query, place.name);
    const unfit = wrongKind(query, place, names.whole);
    const far = metersFrom(query.area, place) > CITY_RADIUS_METERS;
    return {
      place,
      near: insideArea(query, place),
      ...names,
      score: names.score - (far ? FAR_PENALTY : 0),
      match: names.match && !unfit,
    };
  });
  const best = scored.filter((s) => s.near && s.match).sort((a, b) => b.score - a.score)[0];
  if (best) return { place: best.place, confidence: 'verified' };
  if (scored.some((s) => !s.near && s.match)) return 'elsewhere';
  // a name in another script cannot be compared: keep the provider's best local answer, flagged
  const blind = scored.find((s) => s.near && s.incomparable);
  return blind ? { place: blind.place, confidence: 'ambiguous' } : null;
}

export function createResolver(deps: AppDeps, options: LookupOptions): Resolver {
  const { limits, signal, languageCode, left = () => Infinity } = options;
  const searches = new Map<string, Promise<Resolution>>();
  let failures = 0;

  /**
   * Searches and detail fetches each have their own time budget and breaker: slow opening hours
   * must not stop stops from being confirmed.
   */
  // the free map services answer about once a second, so what a trip needs grows with its stops
  const budget = () => {
    const extra = Math.max(0, searches.size - CAPS.lookupsInBaseBudget) * CAPS.extraMsPerLookup;
    return limits.verifyStageMs + Math.min(limits.verifyStageMs, extra);
  };
  const lane = (ms: number) => ({ ms, clock: busyClock(budget), consecutive: 0 });
  const lanes = { search: lane(limits.lookupMs), details: lane(limits.detailsMs) };

  /** A provider call that respects its lane. `null` when it was not made or did not succeed. */
  async function call<T>(
    on: (typeof lanes)['search'],
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<{ value: T } | null> {
    const ms = () => Math.min(on.clock.left(on.ms), left());
    if (on.consecutive >= CAPS.breakerFailures || ms() <= 0) {
      failures++;
      return null;
    }
    const result = await on.clock.run(() => attempt(work, ms(), signal));
    if (result.ok) {
      on.consecutive = 0;
      return { value: result.value };
    }
    failures++;
    on.consecutive++;
    return null;
  }

  async function details(
    placeId: string,
    nameHint: string,
    date?: string,
    level: PlaceDetailLevel = 'planning',
  ) {
    const answer = await call(lanes.details, (s) =>
      deps.places.getDetails(placeId, {
        level,
        nameHint,
        forDate: date,
        languageCode,
        signal: s,
      }),
    );
    return answer ? answer.value : undefined;
  }

  async function prefetch(placeIds: readonly string[]) {
    const { places } = deps;
    const { clock } = lanes.details;
    if (!places.prefetch || placeIds.length < 2) return;
    // no failure is counted: what this does not get is asked for again, one by one
    await clock.run(() =>
      attempt(
        async (s) => places.prefetch?.(placeIds, { languageCode, signal: s }),
        Math.min(clock.left(limits.detailsMs), left()),
        signal,
      ),
    );
  }

  /** The place with this very id, if it is where the stop has to be. */
  async function read(query: PlaceQuery, placeId: string): Promise<Resolution> {
    const place = await details(placeId, query.name, query.date);
    if (!place) return { status: place === null ? 'not_found' : 'failed' };
    if (!LatLngSchema.safeParse(place.location).success) return { status: 'not_found' };
    if (!insideArea(query, place)) return { status: 'elsewhere' };
    if (place.businessStatus === 'closed_permanently') return { status: 'closed_permanently', place };
    return { status: 'matched', place, details: place, confidence: 'verified' };
  }

  async function lookUp(query: PlaceQuery): Promise<Resolution> {
    const { content } = deps.places;
    if (query.placeId) return read(query, query.placeId);
    if (content === 'reference' && isVagueName(query.name, whereIn(query).join(' '))) {
      return { status: 'not_found' };
    }
    const answer = await call(lanes.search, (s) =>
      deps.places.searchText({
        query: searchPhrase(query, content),
        localName: query.localName,
        near: query.area.center,
        ...(query.isPin && { radiusMeters: query.area.radiusMeters }),
        // one or two results means "find this name", not "browse this kind of place"
        limit: 2,
        languageCode,
        signal: s,
      }),
    );
    if (!answer) return { status: 'failed' };
    const picked = pickPlace(answer.value, query, content);
    if (picked === 'elsewhere') return { status: 'elsewhere' };
    if (!picked) return { status: 'not_found' };
    const { place, confidence } = picked;
    const found = (await details(place.id, query.name, query.date)) ?? null;
    if ((found?.businessStatus ?? place.businessStatus) === 'closed_permanently') {
      return { status: 'closed_permanently', place };
    }
    return { status: 'matched', place, details: found, confidence };
  }

  return {
    resolve(query) {
      const { center } = query.area;
      const { name, localName, type, isPin, placeId } = query;
      const key = [query.query, name, localName, type, center?.lat, center?.lng, isPin, placeId]
        .join('|')
        .toLowerCase();
      let pending = searches.get(key);
      if (!pending) {
        if (searches.size >= CAPS.lookupsPerRun) {
          failures++;
          return Promise.resolve<Resolution>({ status: 'failed' });
        }
        pending = lookUp(query);
        searches.set(key, pending);
      }
      return pending;
    },
    details,
    prefetch,
    failures: () => failures,
  };
}

/* Where to look ---------------------------------------------------------------------------------- */

export type FindStop = (
  stop: Pick<PlaceQuery, 'name' | 'query' | 'localName' | 'type'>,
  day: { city: string; date: string },
) => Promise<Resolution>;

export interface Whereabouts {
  /** What the trip's destination is called. */
  destination: string;
  /** The destination, or what is around the stops of a day that is being changed. */
  home: Area;
  /** `home` is a country or as large, so the city of a day says better where its stops are. */
  wide?: boolean;
  /** What a search has to name when no point says where `home` is. */
  homeName?: string;
  locateTown: LocateTown;
  /** Imported places whose name alone does not have to say which one is meant. */
  pinned?: ReadonlyMap<string, PinnedPlace[]>;
}

/** How far a place is from a pin that is meant for it: a park or a castle has its middle somewhere else. */
const PIN_METERS = 500;

/** Looking around a point this close to one already tried finds nothing new. */
const SAME_LOOK_METERS = 40_000;

const sameLook = (a: Area, b: Area) =>
  a === b || Boolean(a.center && b.center && haversineMeters(a.center, b.center) <= SAME_LOOK_METERS);

/**
 * Looks a stop up in the destination, in the town its own search text names and in the city of its
 * day, until it is found in one of them. A stop named like an imported place is that very place, and
 * no namesake: read by its id, or looked for around its pin.
 */
export function createStopFinder(resolver: Resolver, where: Whereabouts): FindStop {
  const { destination, home, wide = false, homeName, locateTown, pinned } = where;

  async function imported(stop: Omit<PlaceQuery, 'area'>, city: string): Promise<Resolution | undefined> {
    const known = pinned?.get(nameKey(stop.name));
    if (!known) return undefined;
    const area = (wide && (await locateTown(city))) || home;
    // the same name is saved in another town, too
    const saved = known.find(({ near }) => insideArea({ ...stop, area }, { location: near }));
    if (!saved) return undefined;
    const { id, near, pin } = saved;
    const looks: PlaceQuery[] = [
      ...(id ? [{ ...stop, area, placeId: id }] : []),
      ...(near ? [{ ...stop, area: { center: near, radiusMeters: PIN_METERS }, isPin: true }] : []),
    ];
    let failed = false;
    for (const look of looks) {
      const found = await resolver.resolve(look);
      if (found.status === 'matched' || found.status === 'closed_permanently') return found;
      failed ||= found.status === 'failed';
    }
    return pin && { status: failed ? 'failed' : 'not_found', at: pin };
  }

  return async ({ name, query, localName, type }, { city, date }) => {
    const town = query.split(',')[1]?.trim() ?? '';
    const ignore = new Set(words([destination, city, town].join(' ')));
    const stop = { name, query, localName, type, date, ignore };
    const own = await imported(stop, city);
    if (own) return own;
    const tried: Area[] = [];
    let answer = { status: 'not_found' } as Resolution;

    /** Whether that settles it. */
    async function look(area: Area | undefined, text = query): Promise<boolean> {
      if (!area || tried.some((before) => sameLook(before, area))) return false;
      tried.push(area);
      const found = await resolver.resolve({ ...stop, query: text, area });
      const settled = found.status !== 'not_found' && found.status !== 'elsewhere';
      // found somewhere else says more than not found
      if (settled || answer.status === 'not_found') answer = found;
      return settled;
    }

    if (!wide && (await look(home))) return answer;
    for (const place of wide ? [city, town] : [town, city]) {
      if (await look(await locateTown(place))) return answer;
    }
    // a restaurant of that name in another town of the country is another restaurant
    if (wide && (tried.length === 0 || (answer.status === 'elsewhere' && !isLocal(type)))) {
      await look(home, homeName ? `${name}, ${homeName}` : query);
    }
    return answer;
  };
}

/** The same for a whole trip. */
export function tripStopFinder(
  resolver: Resolver,
  find: FindArea,
  destination: Destination,
  pinned?: Whereabouts['pinned'],
): FindStop {
  const { name, area, places, wide, sure } = destination;
  return createStopFinder(resolver, {
    pinned,
    destination: name,
    home: area,
    wide,
    homeName: sure && !area.center && places.length === 0 ? name : undefined,
    locateTown: townLocator(find, destination),
  });
}

/** The part of a search text that says where: "Paris, France" of "Louvre, Paris, France". */
const whereIn = ({ query }: PlaceQuery) =>
  query
    .split(',')
    .slice(1)
    .map((part) => part.trim())
    .filter(Boolean);

/**
 * The search for one stop. A provider that returns no names gets the stop's own name and city: with
 * nothing to compare the answer against, the query is all that decides which place comes back.
 */
export function searchPhrase(query: PlaceQuery, content: 'full' | 'reference'): string {
  return content === 'full' ? query.query : [query.name, ...whereIn(query)].join(', ');
}

/** What may be kept on an activity. Google names and addresses are view-time content. */
export function placeRef(place: PlaceSummary, ownTitle: string): PlaceRef {
  return place.provider === 'google'
    ? { provider: place.provider, id: place.id, name: ownTitle }
    : { provider: place.provider, id: place.id, name: place.name, address: place.address };
}
