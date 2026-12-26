/**
 * A small map that answers as Nominatim and Photon do, for tests of what is found rather than of how
 * it was asked for. It keeps their habits: Nominatim needs every word of a name and lists the best
 * known first, or what is closest to a point; Photon forgives a missing word, but tells only one name
 * and one tag, and leaves out what has no name.
 */
import { haversineMeters } from '../../../../shared/engine/geo.ts';
import type { LatLng } from '../../../../shared/schemas.ts';
import { normalizeName } from '../nameMatch.ts';

export interface Spot {
  /** `node/1`, `way/2` or `relation/3`. */
  ref: string;
  at: LatLng;
  /** All tags, names included. The first one is what the map lists it under. */
  tags: Record<string, string>;
  /** As in an answer of Nominatim. */
  address?: Record<string, string>;
  importance?: number;
  /** How far its area reaches from the middle, in degrees. */
  reach?: number;
}

const IS_NAME = /^(\w+_)?name(:|$)/;
/** Nominatim finds nothing farther from a point than this. */
const CLOSE_DEGREES = 0.1;

const words = (text: string) => normalizeName(text).split(' ').filter(Boolean);
const namesOf = ({ tags }: Spot) =>
  Object.entries(tags).flatMap(([key, value]) => (IS_NAME.test(key) ? [value] : []));
const kindsOf = ({ tags }: Spot) => Object.entries(tags).filter(([key]) => !IS_NAME.test(key));
const addressOf = ({ address = {} }: Spot) => words(Object.values(address).join(' '));
const byImportance = (a: Spot, b: Spot) => (b.importance ?? 0) - (a.importance ?? 0);

function pointOf(query: URLSearchParams): LatLng | undefined {
  return query.has('lat') ? { lat: Number(query.get('lat')), lng: Number(query.get('lon')) } : undefined;
}

/** Whether a place is in the box, of which any two corners are given as `lng,lat,lng,lat`. */
function inBox(box: string | null): (spot: Spot) => boolean {
  if (!box) return () => true;
  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = box.split(',').map(Number);
  const between = (value: number, a: number, b: number) => value >= Math.min(a, b) && value <= Math.max(a, b);
  return ({ at }) => between(at.lng, x1, x2) && between(at.lat, y1, y2);
}

function nominatimItem(
  spot: Spot,
  [category, type]: readonly [string, string],
  importance = spot.importance,
) {
  const { ref, at, tags, address = {}, reach } = spot;
  const [osm_type, id] = ref.split('/');
  return {
    osm_type,
    osm_id: Number(id),
    lat: String(at.lat),
    lon: String(at.lng),
    category,
    type,
    addresstype: type,
    importance: importance ?? 0,
    name: tags['name:en'] ?? tags.name ?? '',
    address,
    extratags: Object.fromEntries(kindsOf(spot).filter(([key]) => key !== category)),
    namedetails: Object.fromEntries(Object.entries(tags).filter(([key]) => IS_NAME.test(key))),
    ...(reach && {
      boundingbox: [at.lat - reach, at.lat + reach, at.lng - reach, at.lng + reach].map((v) => v.toFixed(7)),
    }),
  };
}

function nominatim(spots: readonly Spot[], { pathname, searchParams: query }: URL) {
  const listed = (spot: Spot) => nominatimItem(spot, kindsOf(spot)[0] ?? ['place', 'yes']);
  if (pathname.endsWith('/lookup')) {
    const ids = (query.get('osm_ids') ?? '').split(',');
    return spots
      .filter(({ ref }) => ids.includes(`${ref.charAt(0).toUpperCase()}${ref.split('/')[1]}`))
      .map(listed);
  }
  const text = query.get('q') ?? '';
  const limit = Number(query.get('limit') ?? 10);
  const [, key = '', value, lat, lng] = /^\[(\w+)=(\w+)\] (-?[\d.]+),(-?[\d.]+)$/.exec(text) ?? [];
  if (value) {
    const away = ({ at }: Spot) => Math.hypot(at.lat - Number(lat), at.lng - Number(lng));
    return spots
      .filter((spot) => spot.tags[key] === value && away(spot) <= CLOSE_DEGREES)
      .sort((a, b) => away(a) - away(b))
      .slice(0, limit)
      .map((spot) => nominatimItem(spot, [key, value], -away(spot)));
  }
  const [name = [], ...where] = text.split(',').map(words);
  const isCalled = (spot: Spot) => {
    const known = namesOf(spot).map(words);
    const around = new Set([...addressOf(spot), ...known.flat()]);
    return (
      known.some((has) => name.every((word) => has.includes(word))) &&
      where.flat().every((word) => around.has(word))
    );
  };
  return spots
    .filter((spot) => name.length > 0 && isCalled(spot))
    .filter(query.get('bounded') === '1' ? inBox(query.get('viewbox')) : () => true)
    .sort(byImportance)
    .slice(0, limit)
    .map(listed);
}

function photon(spots: readonly Spot[], { pathname, searchParams: query }: URL) {
  const tags = [
    ...query.getAll('osm_tag').map((tag) => tag.replace(':', '=')),
    ...(query.get('include')?.split(',') ?? []).map((tag) => tag.replace(/^osm\.(\w+)\./, '$1=')),
  ];
  const near = pointOf(query);
  const away = ({ at }: Spot) => (near ? haversineMeters(near, at) : 0);
  const wanted = words(query.get('q') ?? '');
  /** How much of what was asked for it is called, or is where it lies. */
  const fit = (spot: Spot) => {
    const known = new Set([...namesOf(spot).flatMap(words), ...addressOf(spot)]);
    const named = new Set(namesOf(spot).flatMap(words));
    if (wanted.length > 0 && !wanted.some((word) => named.has(word))) return 0;
    return wanted.length === 0 ? 1 : wanted.filter((word) => known.has(word)).length / wanted.length;
  };
  const isReverse = pathname.endsWith('/reverse');
  const found = spots
    .filter((spot) => spot.tags.name)
    .filter((spot) => tags.length === 0 || tags.includes((kindsOf(spot)[0] ?? []).join('=')))
    .filter(
      isReverse ? (spot) => away(spot) <= Number(query.get('radius') ?? 1) * 1000 : inBox(query.get('bbox')),
    )
    .filter((spot) => fit(spot) >= 0.5)
    .sort((a, b) => (isReverse ? away(a) - away(b) : fit(b) - fit(a) || byImportance(a, b)))
    .slice(0, Number(query.get('limit') ?? 15));
  return {
    type: 'FeatureCollection',
    features: found.map((spot) => {
      const { road, house_number, city, state, country, country_code, postcode } = spot.address ?? {};
      const [key, value] = kindsOf(spot)[0] ?? [];
      return {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [spot.at.lng, spot.at.lat] },
        properties: {
          osm_type: spot.ref.charAt(0).toUpperCase(),
          osm_id: Number(spot.ref.split('/')[1]),
          osm_key: key,
          osm_value: value,
          name: spot.tags[`name:${query.get('lang')}`] ?? spot.tags.name,
          street: road,
          housenumber: house_number,
          postcode,
          city,
          state,
          country,
          countrycode: country_code?.toUpperCase(),
        },
      };
    }),
  };
}

/** What Nominatim or Photon answers about these places; nothing for any other host. */
export function askMap(spots: readonly Spot[], url: URL): unknown {
  if (url.host.startsWith('nominatim')) return nominatim(spots, url);
  if (url.host.startsWith('photon')) return photon(spots, url);
  return undefined;
}
