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
import { attempt, busyClock } from './async.ts';
import { CAPS, type Limits } from './limits.ts';
import type { Area } from './research.ts';
import { isVagueName, matchNames, type NameMatch } from './text.ts';

export interface PlaceQuery {
  /** The stop's own name. */
  name: string;
  /** What to search for, e.g. "Uffizi Gallery, Florence". */
  query: string;
  area: Area;
  /** Planned date of the visit, for date-specific opening hours. */
  date?: string;
  /** Words shared by everything in the area, which identify no particular place. */
  ignore?: ReadonlySet<string>;
  /** What the stop is meant to be, so that a restaurant is not taken for the monument it names. */
  type?: ActivityType;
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
  | { status: 'not_found' }
  /** The places service failed, timed out or is being left alone after repeated failures. */
  | { status: 'failed' };

export interface Resolver {
  resolve(query: PlaceQuery): Promise<Resolution>;
  /** `undefined` when the lookup failed, `null` when the provider does not know the id. */
  details(
    placeId: string,
    nameHint: string,
    date?: string,
    level?: PlaceDetailLevel,
  ): Promise<PlaceDetails | null | undefined>;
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

export function distanceFrom(area: Area, place: { location?: { lat: number; lng: number } }): number | null {
  return area.center && place.location ? haversineMeters(area.center, place.location) : null;
}

export const insideArea = (area: Area, place: PlaceSummary) =>
  (distanceFrom(area, place) ?? 0) <= area.radiusMeters;

/** Compares the found name with the stop name and with the searched subject, keeping the better one. */
function compare(query: PlaceQuery, found: string): NameMatch {
  const subject = query.query.split(',')[0] ?? query.query;
  const a = matchNames(query.name, found, query.ignore);
  const b = matchNames(subject, found, query.ignore);
  const best = b.score > a.score ? b : a;
  return {
    score: best.score,
    match: a.match || b.match,
    whole: a.whole || b.whole,
    incomparable: a.incomparable && b.incomparable,
  };
}

const EATING = /restaurant|food|cafe|coffee|bar|pub|bakery|meal|market|ice_cream|winery|brewery/i;
const SEEING = /attraction|museum|gallery|landmark|church|temple|shrine|park|market|shop|neighbou?rhood/i;

/**
 * A shared word is not enough across kinds: "Armando al Pantheon" (a restaurant) and the Pantheon
 * are different places.
 */
function wrongKind(query: PlaceQuery, place: PlaceSummary, whole: boolean): boolean {
  const types = place.types ?? [];
  if (types.length === 0 || !query.type || whole) return false;
  if (query.type === 'food') return !types.some((t) => EATING.test(t));
  const onlyEating = types.some((t) => EATING.test(t)) && !types.some((t) => SEEING.test(t));
  return onlyEating && query.type !== 'nightlife' && query.type !== 'custom';
}

type Pick = { place: PlaceSummary; confidence: 'verified' | 'ambiguous' | 'located' } | 'elsewhere' | null;

export function pickPlace(results: PlaceSummary[], query: PlaceQuery, content: 'full' | 'reference'): Pick {
  // one impossible position would make the finished plan invalid
  const located = results.filter((r) => LatLngSchema.safeParse(r.location).success);
  const inside = located.filter((r) => insideArea(query.area, r));
  if (content === 'reference') {
    // the name only echoes our own label, so position, and the kind when given, is all there is to check
    const fitting = inside.find((place) => !wrongKind(query, place, false));
    if (fitting) return { place: fitting, confidence: 'located' };
    return inside.length === 0 && located.length > 0 ? 'elsewhere' : null;
  }
  const scored = located.map((place) => {
    const names = compare(query, place.name);
    const unfit = wrongKind(query, place, names.whole);
    return { place, near: insideArea(query.area, place), ...names, match: names.match && !unfit };
  });
  const best = scored.filter((s) => s.near && s.match).sort((a, b) => b.score - a.score)[0];
  if (best) return { place: best.place, confidence: 'verified' };
  if (scored.some((s) => !s.near && s.match)) return 'elsewhere';
  // a name in another script cannot be compared: keep the provider's best local answer, flagged
  const blind = scored.find((s) => s.near && s.incomparable);
  return blind ? { place: blind.place, confidence: 'ambiguous' } : null;
}

export function createResolver(
  deps: AppDeps,
  options: { limits: Limits; signal: AbortSignal; languageCode?: string },
): Resolver {
  const { limits, signal, languageCode } = options;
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
    if (on.consecutive >= CAPS.breakerFailures || on.clock.expired()) {
      failures++;
      return null;
    }
    const result = await on.clock.run(() => attempt(work, on.clock.left(on.ms), signal));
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

  async function lookUp(query: PlaceQuery): Promise<Resolution> {
    const { content } = deps.places;
    const city = query.query.split(',').at(-1)?.trim() ?? '';
    if (content === 'reference' && isVagueName(query.name, city)) return { status: 'not_found' };
    const answer = await call(lanes.search, (s) =>
      deps.places.searchText({
        query: searchPhrase(query, content),
        near: query.area.center,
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
      const { name, type } = query;
      const key = [query.query.toLowerCase(), name.toLowerCase(), type, center?.lat, center?.lng].join('|');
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
    failures: () => failures,
  };
}

/**
 * The search for one stop. A provider that returns no names gets the stop's own name and city: with
 * nothing to compare the answer against, the query is all that decides which place comes back.
 */
export function searchPhrase(query: PlaceQuery, content: 'full' | 'reference'): string {
  if (content === 'full') return query.query;
  const parts = query.query.split(',').map((part) => part.trim());
  const city = parts.length > 1 ? parts.at(-1) : undefined;
  return city ? `${query.name}, ${city}` : query.name;
}

/** What may be kept on an activity. Google names and addresses are view-time content. */
export function placeRef(place: PlaceSummary, ownTitle: string): PlaceRef {
  return place.provider === 'google'
    ? { provider: place.provider, id: place.id, name: ownTitle }
    : { provider: place.provider, id: place.id, name: place.name, address: place.address };
}
