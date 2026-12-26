/**
 * Places by what they are: "museums in Florence", a pharmacy close by, "ramen near the station".
 *
 * Nominatim lists what is closest to a point, which is what counts for dinner or a pharmacy. The best
 * of a whole town is a question for Photon, which puts the best-known places first. Where one of them
 * does not answer or has nothing, the other one is asked.
 */
import { haversineMeters } from '../../../shared/engine/geo.ts';
import type { LatLng } from '../../../shared/schemas.ts';
import { toAppError } from '../../lib/errors.ts';
import { isAbortError } from './common.ts';
import { closestName, normalizeName } from './nameMatch.ts';
import type { BoundingBox, OpenData, OsmFeature } from './openServices.ts';
import { areasOf, fameOf, isKnown, viewbox } from './osmFeature.ts';
import { doesServe, whereInQuery, type PlaceCategory } from './osmTypes.ts';
import { areaMatches, FAR_METERS, MAX_METERS, splitQuery } from './proximity.ts';

/** The most that Nominatim gives in one answer, and Photon. */
const CLOSEST = 40;
const BEST_KNOWN = 50;
/** Nominatim takes one request for each tag, so only the first ones of a kind are asked for. */
const TAGS_AT_ONCE = 3;
/** The extent of a village or a square can be tiny; its restaurants are just outside. */
const SMALLEST_AREA_METERS = 800;
/** The middle of a larger area is nowhere in particular, and the box around it reaches into others. */
const LARGEST_AREA_METERS = 60_000;
/** Fewer notable results than this, and anything of the kind will do. */
const FEW = 3;

/** Where a search for a kind of place looks. */
export interface SearchArea {
  center: LatLng;
  /** All of an area counts, not just what is close to its middle. */
  whole?: { name: string; radiusMeters: number; box?: BoundingBox };
}

export interface Wish {
  category: PlaceCategory;
  area: SearchArea;
  /** How far from a point; an area is as large as it is. */
  radiusMeters?: number;
  /** How many are wanted. */
  limit: number;
  language: string;
  signal?: AbortSignal;
}

/**
 * What a query such as "museums in Florence" names after the kind of place, if it can be found.
 * `near` is where the trip is.
 */
export async function areaIn(
  data: OpenData,
  query: string,
  { category, near, language, signal }: Pick<Wish, 'category' | 'language' | 'signal'> & { near?: LatLng },
): Promise<SearchArea | undefined> {
  const where = whereInQuery(query);
  if (!where) return undefined;
  const { name } = splitQuery(where.place);
  // Nominatim tells every name of a place, so "Firenze" is found as well as "Florence"
  const params = { q: where.place, limit: '5', ...(near && { viewbox: viewbox(near, FAR_METERS) }) };
  try {
    const found = await data.nominatimSearch(params, language, signal, true);
    const area = found.find(
      (f) =>
        closestName(name, f.names).score === 1 && (!near || haversineMeters(near, f.location) <= MAX_METERS),
    );
    if (!area) return undefined;
    const { location: center, boundingBox: box } = area;
    if (!where.whole) return { center };
    const reach = box ? haversineMeters(center, { lat: box.north, lng: box.east }) : 0;
    // there is no dinner in the middle of a region; the trip at least is somewhere
    if (reach > LARGEST_AREA_METERS && !category.sight) return near ? undefined : { center };
    const radiusMeters = Math.max(SMALLEST_AREA_METERS, reach);
    return {
      center,
      whole: { name: area.name ?? name, radiusMeters, box: reach < radiusMeters ? undefined : box },
    };
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) throw err;
    return undefined;
  }
}

/** The places of a kind, those to show first in front. Throws when no service answered. */
export async function placesOfKind(data: OpenData, wish: Wish): Promise<OsmFeature[]> {
  const { category, language, signal } = wish;
  const { center, whole } = wish.area;
  // the sights of a city are worth crossing it for; dinner is not
  const wantsBest = category.sight === true && whole !== undefined;
  const radius = wantsBest
    ? whole.radiusMeters
    : Math.min(whole?.radiusMeters ?? Infinity, (!whole && wish.radiusMeters) || category.radiusMeters);
  const tags = [...category.tags, ...(category.also ?? [])];

  const distance = ({ location }: OsmFeature) => haversineMeters(center, location);
  const closestFirst = (a: OsmFeature, b: OsmFeature) => distance(a) - distance(b);
  const bestFirst = (a: OsmFeature, b: OsmFeature) => fameOf(b) - fameOf(a);
  const inReach = (features: OsmFeature[]) =>
    features
      .filter((feature) => distance(feature) <= radius && (category.unnamed || feature.name))
      .sort(wantsBest ? bestFirst : closestFirst);

  async function photon(path: 'photonSearch' | 'photonReverse', params: Record<string, string>) {
    const include = tags.map((tag) => `osm.${tag.replace('=', '.')}`).join(',');
    const query = new URLSearchParams({ ...params, include, limit: String(BEST_KNOWN) });
    return data.completed(await data[path](query, signal, true), language, signal, true);
  }

  /** What is closest, for the first tags of the kind. */
  async function closest(): Promise<OsmFeature[]> {
    const point = `${center.lat.toFixed(5)},${center.lng.toFixed(5)}`;
    const lists = category.tags.slice(0, TAGS_AT_ONCE).map((tag) => {
      const query = { q: `[${tag}] ${point}`, limit: String(CLOSEST) };
      return data.nominatimSearch(query, language, signal, true);
    });
    return inReach((await Promise.all(lists)).flat());
  }

  /** What is closest as well, for all of its tags at once. Photon does not know what has no name. */
  async function around(): Promise<OsmFeature[]> {
    const { lat, lng } = center;
    return inReach(
      await photon('photonReverse', {
        lat: String(lat),
        lon: String(lng),
        radius: String(radius / 1000),
      }),
    );
  }

  /** The best-known ones of the whole area. */
  async function bestKnown(): Promise<OsmFeature[]> {
    const { box, name = '' } = whole ?? {};
    const bbox = box ? [box.west, box.south, box.east, box.north].join(',') : viewbox(center, radius);
    const found = (await photon('photonSearch', { bbox })).sort(bestFirst);
    const inside =
      radius > LARGEST_AREA_METERS ? found.filter((feature) => areaMatches(name, areasOf(feature))) : [];
    return inside.length > 0 ? inside : found;
  }

  /** What serves it, or says so in its name. */
  async function named(words: readonly string[]): Promise<OsmFeature[]> {
    const { lat, lng } = center;
    const query = new URLSearchParams({
      q: words.join(' '),
      lat: String(lat),
      lon: String(lng),
      bbox: viewbox(center, radius),
      limit: String(BEST_KNOWN),
    });
    for (const tag of category.tags) query.append('osm_tag', tag.replace('=', ':'));
    const found = await data.completed(await data.photonSearch(query, signal, true), language, signal, true);
    const says = ({ names }: OsmFeature, word: string) =>
      names.some((name) => normalizeName(name).includes(word));
    return inReach(
      found.filter((feature) =>
        words.every((word) => says(feature, word) || doesServe(feature.tags, [word])),
      ),
    );
  }

  let answered = false;
  let failure: unknown;
  const ask = async (way: () => Promise<OsmFeature[]>): Promise<OsmFeature[]> => {
    try {
      const found = await way();
      answered = true;
      return found;
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw err;
      failure = err;
      return [];
    }
  };
  const firstOf = async (...ways: (() => Promise<OsmFeature[]>)[]): Promise<OsmFeature[]> => {
    for (const way of ways) {
      const found = await ask(way);
      if (found.length > 0) return found;
    }
    return [];
  };

  const { serves } = category;
  let found: OsmFeature[];
  if (serves) {
    found = (await ask(closest)).filter((feature) => doesServe(feature.tags, serves));
    if (found.length < wish.limit) found = inReach([...found, ...(await ask(() => named(serves)))]);
  } else if (category.unnamed) found = await ask(closest);
  else if (wantsBest) found = await firstOf(bestKnown, closest);
  else found = await firstOf(...(tags.length > TAGS_AT_ONCE ? [around, closest] : [closest, around]));
  // "nothing found" is only true if somebody actually looked
  if (!answered) throw toAppError(failure);

  if (!category.sight) return found;
  const notable = found.filter(isKnown);
  // a village has few famous sights: then anything of the kind will do
  if (category.notableOnly && notable.length >= FEW) return notable;
  return wantsBest ? found : [...notable, ...found.filter((feature) => !isKnown(feature))];
}
