/**
 * Places by their name: whom to ask for them, and which of the things that a map calls so is the
 * place somebody means. A famous sight shares its name with its bus stop, its information boards, the
 * road around it, a restaurant in the next town and a park bench; and often it is on the map itself
 * more than once.
 */
import { haversineMeters } from '../../../shared/engine/geo.ts';
import type { LatLng } from '../../../shared/schemas.ts';
import { toAppError } from '../../lib/errors.ts';
import { isAbortError } from './common.ts';
import { closestName, isCalled, normalizeName, SAME_NAME, SAME_PLACE, tellingWords } from './nameMatch.ts';
import type { OpenData, OsmFeature } from './openServices.ts';
import { areasOf, fameOf, hasTag, isKnown, photonLanguage, tagOf, viewbox } from './osmFeature.ts';
import { describeTag, isBusinessTag, isSightTag, type PlaceCategory } from './osmTypes.ts';
import { areaMatches, FAR_METERS, isPlausibleMatch, splitQuery } from './proximity.ts';

export interface Wanted {
  /** "Uffizi Gallery, Florence": the name, and where it is. */
  query: string;
  /** What signs there call it: "Galleria degli Uffizi". */
  localName?: string;
  near?: LatLng;
  /** With it `near` is a pin on the place, and not just the middle of the town. */
  radiusMeters?: number;
  /** One place is meant, and none is better than another one. */
  verifying: boolean;
}

export interface Match {
  feature: OsmFeature;
  /** The name it was recognized by, in the traveler's language if that is as close. */
  name: string;
  /** How close the names are. 0: it is something else, whatever it is called. */
  score: number;
  /** It has that name, is where it was looked for, and is no road or area that is so called as well. */
  isSure: boolean;
}

/** How far around the trip a name is looked for first. A larger box has more namesakes in it. */
const AROUND_METERS = 40_000;
/** So many things have the name of a famous sight that it need not be among the first ones. */
const CANDIDATES = 20;
/** Features that are areas or roads: a search means them only when it says their whole name. */
const AREA_KEYS = new Set(['place', 'boundary', 'highway']);
/** This close to the middle of a town, a place is in it, whatever its address says. */
const IN_TOWN_METERS = 10_000;
/** So many businesses share half their name with something else that it is mere chance. */
const SAME_BUSINESS = 0.75;
/** Every town has a "Mercato Centrale": this far from the one that was named, it is another one. */
const LOCAL_METERS = 25_000;
/** So well known that a namesake outside of the town is the one that is meant: Versailles. */
const WELL_KNOWN = 0.4;
/** Things of one name no farther apart than this are one place, mapped more than once. */
const SAME_SITE_METERS = 250;

/** Things called after the sight next to them, which nobody goes to see. */
const NO_STOPS =
  /^(public_transport=(?!station$)|railway=(stop|platform|\w+_stop|\w+_entrance|switch|signal|construction|\w*crossing)$|highway=(bus_stop|platform|elevator|motorway|\w+_(link|junction|signals)|services?|rest_area|track|construction|proposed)|amenity=(\w*parking|(bicycle|car|motorcycle|boat)_|taxi|atm$|toilets|fuel|charging_|post_box|vending_|waste_|recycling|bench|shelter)|(emergency|information|barrier|power)=|tourism=information)/;
const STATIONS =
  /^(railway=(station|halt)|public_transport=station|amenity=(bus_station|ferry_terminal)|aerialway=|aeroway=|building=train_station)/;
/** Ways that people walk for their own sake. */
const WALKED = /^highway=(pedestrian|footway|path|steps|living_street|cycleway)$/;

/** Whether somebody asking for this name can mean the feature, and not what it is called after. */
function isMeant(feature: OsmFeature, tag: string, name: string, score: number): boolean {
  if (NO_STOPS.test(tag)) return false;
  // people come to see some stations, too
  if (STATIONS.test(tag)) return isCalled(name, 'station') || Boolean(feature.tags.tourism);
  if (!tag.startsWith('highway=') || isCalled(name, 'street', 'square')) return true;
  // the Champs-Élysées is a road as well; only Nominatim tells which ones are known
  return (score === 1 && WALKED.test(tag)) || isKnown(feature);
}

interface Judged extends Match {
  distance: number;
  isThere: boolean;
  isBusiness: boolean;
  /** 2: people go there for its own sake. 1: a square, a quarter. 0: a road, a shop, a building. */
  kind: number;
  /** Its own name is that, and not only what some call it. */
  isItsName: boolean;
}

/** How likely it is that somebody means this one, when several have the name. */
const standing = ({ feature, kind, isItsName, isThere, isBusiness }: Judged) =>
  fameOf(feature) + (isItsName ? 0.15 : 0) + (isThere ? 0.1 : 0) + kind * 0.05 - (isBusiness ? 0.2 : 0);

/** Nothing for what is in the wrong place, or an area that only shares a word with the name. */
function judge(feature: OsmFeature, wanted: Wanted): Judged | undefined {
  const { query, localName, near, radiusMeters, verifying } = wanted;
  const { name, area, region } = splitQuery(query);
  const { location, address } = feature;
  const areas = areasOf(feature);
  const isPlausible = isPlausibleMatch({ location, areas }, { query, near, radiusMeters, verifying });
  if (!feature.name || !isPlausible) return undefined;

  const distance = near ? haversineMeters(near, location) : 0;
  const isInTown = near !== undefined && distance <= IN_TOWN_METERS;
  const isThere = isInTown || (area ? areaMatches(area, areas) : !near);
  // elsewhere the name of its own town tells a place from the one meant: "Duomo di Prato"
  const town = isThere ? [address.city, address.state, address.country] : [];
  const tag = tagOf(feature);
  const kindTag = tag?.join('=') ?? '';
  const isBusiness = isBusinessTag(kindTag);
  const known = {
    types: tag && describeTag(tag[0], tag[1], feature.tags).types,
    areas: [area, region, ...town],
    isBusiness,
  };
  const compare = (names: readonly string[]) => {
    const own = closestName(name, names, known);
    const local = localName ? closestName(localName, names, known) : { score: 0 };
    return local.score > own.score ? local : own;
  };
  const closest = compare(feature.names);
  if (AREA_KEYS.has(tag?.[0] ?? '') && closest.score < SAME_NAME) return undefined;
  const shown = compare([feature.name]);

  const isRoad = kindTag.startsWith('highway=');
  const isElsewhere = isBusiness && area !== undefined && !isThere && distance > LOCAL_METERS;
  const isIt =
    closest.score >= (isBusiness ? SAME_BUSINESS : SAME_PLACE) &&
    !isElsewhere &&
    isMeant(feature, kindTag, name, closest.score);
  return {
    feature,
    name: shown.score >= SAME_NAME ? feature.name : (closest.name ?? feature.name),
    score: isIt ? closest.score : 0,
    distance,
    isThere,
    isBusiness,
    isItsName: shown.score >= SAME_NAME,
    kind: isSightTag(kindTag) ? 2 : isRoad || isBusiness ? 0 : 1,
    isSure:
      isIt &&
      closest.score >= SAME_NAME &&
      (isThere || fameOf(feature) >= WELL_KNOWN) &&
      (!isRoad || isKnown(feature) || isCalled(name, 'street')),
  };
}

/** Of one place that is mapped more than once, the entry that says the most about it. */
function mostTelling(best: Judged, others: readonly Judged[]): Judged {
  const { name, location } = best.feature;
  const says = ({ kind, feature }: Judged) => kind + (feature.tags.opening_hours ? 0.5 : 0);
  const entries = others.filter(
    ({ feature, isSure }) =>
      isSure &&
      normalizeName(feature.name ?? '') === normalizeName(name ?? '') &&
      haversineMeters(location, feature.location) <= SAME_SITE_METERS,
  );
  return entries.reduce((top, entry) => (says(entry) > says(top) ? entry : top), best);
}

/** What the map found, the place that is meant first. When verifying a name, nothing but that place. */
export function matchesOf(features: readonly OsmFeature[], wanted: Wanted): Match[] {
  const { verifying, radiusMeters } = wanted;
  const all = features.flatMap((feature) => judge(feature, wanted) ?? []);
  const isPin = verifying && radiusMeters !== undefined;
  const byLikelihood = (a: Judged, b: Judged) =>
    Number(b.score >= SAME_NAME) - Number(a.score >= SAME_NAME) ||
    (isPin ? a.distance - b.distance : standing(b) - standing(a)) ||
    b.score - a.score ||
    a.distance - b.distance;

  const only = (list: Judged[], isBetter: (found: Judged) => boolean) =>
    list.some(isBetter) ? list.filter(isBetter) : list;
  let found = all.filter((match) => match.score > 0);
  if (verifying) {
    found = only(found, (match) => match.isThere || match.isSure);
    // what only shares words with the name is no answer next to a place that has it
    found = only(found, (match) => match.score >= SAME_NAME);
    // a pin tells which one is meant; without it a church is, and not the café that is called after it
    if (!isPin) found = only(found, (match) => !match.isBusiness);
  }
  found.sort(byLikelihood);
  const [best] = found;
  if (best && !isPin) {
    const first = mostTelling(best, found);
    found = [first, ...found.filter((match) => match !== first)];
  }
  // a person who searches also sees what is only called something like it
  return verifying ? found : [...found, ...all.filter((match) => match.score === 0)];
}

interface Search {
  /** Those of this kind are preferred. */
  kind?: PlaceCategory;
  limit: number;
  language: string;
  signal?: AbortSignal;
}

/**
 * How to ask for a name, the most promising way first: around the trip by what signs there call the
 * place, then as it was asked for, then with Photon, which forgives a spelling and looks farther
 * away, and last by the words that a name in another language shares with it.
 */
function waysToAsk(data: OpenData, wanted: Wanted, { kind, limit, language, signal }: Search) {
  const { query, localName, near, radiusMeters, verifying } = wanted;
  const { name, area } = splitQuery(query);
  // more than a name to check: a person is searching
  const first = !verifying;
  const nominatim = (params: Record<string, string>) =>
    data.nominatimSearch({ ...params, limit: String(CANDIDATES) }, language, signal, first);

  const called = (text: string) => () =>
    near
      ? nominatim({ q: text, viewbox: viewbox(near, radiusMeters ?? AROUND_METERS), bounded: '1' })
      : nominatim({ q: [text, ...query.split(',').slice(1)].join(',') });

  async function farther() {
    const params = new URLSearchParams({
      q: query,
      limit: String(limit + 8),
      ...photonLanguage(language),
      ...(near && { lat: String(near.lat), lon: String(near.lng) }),
      ...(near && radiusMeters && { bbox: viewbox(near, radiusMeters) }),
    });
    for (const tag of kind?.tags ?? []) params.append('osm_tag', tag.replace('=', ':'));
    try {
      const found = await data.photonSearch(params, signal, first);
      return await data.completed(found, language, signal, first);
    } catch (err) {
      if (signal?.aborted || !near || radiusMeters) throw err;
      return nominatim({ q: query, viewbox: viewbox(near, FAR_METERS) });
    }
  }

  const names = new Map([localName, name].flatMap((n) => (n ? [[normalizeName(n), n]] : [])));
  // a restaurant is known by all of its name
  const telling = isCalled(name, 'food', 'lodging') ? undefined : tellingWords(name, [area]);
  return [...[...names.values()].map(called), farther, ...(telling ? [called(telling)] : [])];
}

/** The places of a name, the one that is meant first. Throws when no service answered. */
export async function placesCalled(data: OpenData, wanted: Wanted, search: Search): Promise<Match[]> {
  const { kind, signal } = search;
  const ways = waysToAsk(data, wanted, search);
  const found = new Map<string, OsmFeature>();
  let answered = false;
  let failure: unknown;
  const ask = async (...some: typeof ways) => {
    const answers = await Promise.all(
      some.map((way) =>
        way().catch((err: unknown) => {
          if (isAbortError(err) || signal?.aborted) throw err;
          failure = err;
        }),
      ),
    );
    for (const answer of answers) {
      answered ||= answer !== undefined;
      for (const feature of answer ?? []) if (!found.has(feature.ref)) found.set(feature.ref, feature);
    }
    return matchesOf([...found.values()], wanted);
  };

  // whoever searches wants to see what there is; a name to check has one answer
  let matches = wanted.verifying ? [] : await ask(...ways.splice(0, 2));
  for (const way of ways) {
    const [best] = matches;
    if (wanted.verifying ? best?.isSure : best && best.score > 0) break;
    matches = await ask(way);
  }
  // "nothing found" is only true if somebody actually looked
  if (!answered) throw toAppError(failure);

  const ofKind =
    kind && matches.filter(({ feature }) => hasTag(feature, [...kind.tags, ...(kind.also ?? [])]));
  return ofKind?.length ? ofKind : matches;
}
