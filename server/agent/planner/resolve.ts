/**
 * Matching a proposed name to a real place. A result is accepted when it lies in the destination
 * and, if the provider returns names, when the name is recognisably the one we asked for.
 */
import { haversineMeters } from '../../../shared/engine/index.ts';
import type { ActivityType, PlaceDetails, PlaceRef, PlaceSummary } from '../../../shared/schemas.ts';
import type { AppDeps } from '../../types.ts';
import { attempt, stageClock } from './async.ts';
import { CAPS, type Limits } from './limits.ts';
import type { Area } from './research.ts';
import { matchNames, type NameMatch } from './text.ts';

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
      confidence: 'verified' | 'ambiguous';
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
  details(placeId: string, nameHint: string, date?: string): Promise<PlaceDetails | null | undefined>;
  /** How many lookups could not be completed. */
  failures(): number;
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

type Pick = { place: PlaceSummary; confidence: 'verified' | 'ambiguous' } | 'elsewhere' | null;

export function pickPlace(results: PlaceSummary[], query: PlaceQuery, content: 'full' | 'reference'): Pick {
  const located = results.filter((r) => r.location);
  const inside = located.filter((r) => insideArea(query.area, r));
  if (content === 'reference') {
    // the name only echoes our own label, so distance is the one thing that can be checked
    if (inside[0]) return { place: inside[0], confidence: 'verified' };
    return located.length > 0 ? 'elsewhere' : null;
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
  const clock = stageClock(limits.verifyStageMs);
  const searches = new Map<string, Promise<Resolution>>();
  let failures = 0;
  let consecutive = 0;

  /** A provider call that respects the breaker and the stage budget. */
  async function call<T>(work: (signal: AbortSignal) => Promise<T>): Promise<{ value: T } | null> {
    if (consecutive >= CAPS.breakerFailures || clock.expired()) {
      failures++;
      return null;
    }
    const result = await attempt(work, clock.left(limits.lookupMs), signal);
    if (result.ok) {
      consecutive = 0;
      return { value: result.value };
    }
    failures++;
    consecutive++;
    return null;
  }

  async function details(placeId: string, nameHint: string, date?: string) {
    const answer = await call((s) =>
      deps.places.getDetails(placeId, {
        level: 'planning',
        nameHint,
        forDate: date,
        languageCode,
        signal: s,
      }),
    );
    return answer ? answer.value : undefined;
  }

  async function lookUp(query: PlaceQuery): Promise<Resolution> {
    const answer = await call((s) =>
      deps.places.searchText({
        query: query.query,
        near: query.area.center,
        limit: 3,
        languageCode,
        signal: s,
      }),
    );
    if (!answer) return { status: 'failed' };
    const picked = pickPlace(answer.value, query, deps.places.content);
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
        pending = lookUp(query);
        searches.set(key, pending);
      }
      return pending;
    },
    details,
    failures: () => failures,
  };
}

/** What may be kept on an activity. Google names and addresses are view-time content. */
export function placeRef(place: PlaceSummary, ownTitle: string): PlaceRef {
  return place.provider === 'google'
    ? { provider: place.provider, id: place.id, name: ownTitle }
    : { provider: place.provider, id: place.id, name: place.name, address: place.address };
}
