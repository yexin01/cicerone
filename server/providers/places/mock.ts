/**
 * Demo places: a small gazetteer for Rome, Lisbon and Tokyo, plus deterministic made-up places for
 * any other query or city. Generated ids carry their own data, so they resolve on any instance.
 */
import type { AutocompleteSuggestion } from '../../../shared/api.ts';
import type { LatLng, PlaceDetails, PlaceSummary } from '../../../shared/schemas.ts';
import { hashString } from '../../lib/hash.ts';
import type { PlaceAutocomplete, PlacesProvider, PlaceTextSearch } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import {
  CITIES,
  cityNames,
  findCityInText,
  nearestCity,
  normalizeText,
  type DemoCity,
} from '../geocoding/cities.ts';
import { haversineMeters } from '../routing/estimate.ts';
import { isOpenAt, localDayAndMinutes, weeklyHours } from './demoHours.ts';
import { DEMO_HUBS, DEMO_PLACES, TYPE_INFO, type DemoPlace } from './gazetteer.ts';

const STOPWORDS = new Set(
  'the a an of to and or for best top good great do see visit what with some around city center centre must'.split(
    ' ',
  ),
);
const GENERIC = new Set(
  'things thing attractions attraction sights sightseeing places place highlights'.split(' '),
);

const CATEGORIES = new Map<string, string[]>(
  Object.entries({
    'museum museums': ['museum', 'art_gallery'],
    'art gallery galleries': ['art_gallery'],
    'history historic historical landmark landmarks': ['historical_landmark', 'museum'],
    'church churches cathedral temple temples shrine': ['church', 'temple', 'shrine'],
    'park parks garden gardens nature': ['park'],
    'view views viewpoint viewpoints panorama': ['viewpoint'],
    'food eat foodie': ['restaurant', 'market', 'cafe'],
    'restaurant restaurants dinner trattoria ramen sushi pizza pasta seafood tapas': ['restaurant'],
    lunch: ['restaurant', 'market'],
    'coffee cafe cafes breakfast gelato bakery': ['cafe'],
    'market markets': ['market'],
    'shop shops shopping': ['shopping', 'market'],
    'bar bars nightlife drinks': ['bar'],
  }).flatMap(([words, types]) => words.split(' ').map((word) => [word, types] as const)),
);

const TEMPLATES: readonly [suffix: string, type: string][] = [
  ['Old Town Walk', 'neighborhood'],
  ['Art Museum', 'art_gallery'],
  ['Corner Trattoria', 'restaurant'],
  ['Cathedral', 'church'],
  ['Central Market', 'market'],
  ['Riverside Park', 'park'],
  ['Harbour Kitchen', 'restaurant'],
  ['History Museum', 'museum'],
  ['Panorama Viewpoint', 'viewpoint'],
  ['Morning Café', 'cafe'],
  ['Garden Bistro', 'restaurant'],
  ['Design Quarter', 'shopping'],
  ['Grand Square', 'plaza'],
  ['Botanical Garden', 'park'],
  ['Lantern Bar', 'bar'],
];

const GENERATED_PREFIX = 'mockg:';

const words = (text: string) =>
  normalizeText(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
const titleCase = (text: string) =>
  text.replace(/(^|[\s-])(\p{Ll})/gu, (_, gap: string, c: string) => gap + c.toUpperCase());

function hashedPoint(text: string): LatLng {
  const hash = hashString(normalizeText(text));
  return { lat: ((hash % 1050) - 450) / 10, lng: (((hash >>> 11) % 3600) - 1800) / 10 };
}

/** A made-up place. Everything about it follows from the name, type and point. */
function generated(name: string, type: string, location: LatLng): DemoPlace {
  const cleanName = name.replace(/\p{Surrogate}/gu, '') || 'Demo place';
  const letters = Array.from(cleanName).slice(0, 60);
  // ids travel in query strings, which the details endpoint caps at 300 characters
  while (encodeURIComponent(letters.join('')).length > 220) letters.pop();
  const shortName = letters.join('');
  const point = { lat: Number(location.lat.toFixed(4)), lng: Number(location.lng.toFixed(4)) };
  const id = `${GENERATED_PREFIX}${point.lat},${point.lng}:${type}:${encodeURIComponent(shortName)}`;
  const hash = hashString(id);
  return {
    id,
    city: nearestCity(point)?.key ?? '',
    name: shortName,
    location: point,
    types: TYPE_INFO[type]?.types ?? [type],
    rating: 4 + (hash % 9) / 10,
    reviews: 100 + (hash % 900),
    priceLevel: 1 + (hash % 3),
    hours: type === 'park' || type === 'plaza' || type === 'neighborhood' ? 'always' : '09:00-23:00',
    closedDays: [],
    blurb: `A made-up demo place called ${shortName}.`,
  };
}

function parseGenerated(id: string): DemoPlace | undefined {
  const match = /^mockg:(-?[\d.]+),(-?[\d.]+):([a-z_]+):(.+)$/.exec(id);
  if (!match) return undefined;
  const [, lat, lng, type = 'tourist_attraction', name = ''] = match;
  const location = { lat: Number(lat), lng: Number(lng) };
  if (Math.abs(location.lat) > 90 || Math.abs(location.lng) > 180) return undefined;
  try {
    return generated(decodeURIComponent(name), type, location);
  } catch {
    return undefined;
  }
}

const cityPlaceId = (c: DemoCity) => `mock-city-${c.key}`;

function findById(id: string): DemoPlace | undefined {
  if (id.startsWith(GENERATED_PREFIX)) return parseGenerated(id);
  const found = DEMO_PLACES.find((p) => p.id === id) ?? DEMO_HUBS.find((p) => p.id === id);
  if (found) return found;
  const city = CITIES.find((c) => cityPlaceId(c) === id);
  if (!city) return undefined;
  return {
    ...generated(city.name, 'neighborhood', city.location),
    id,
    types: ['locality'],
    blurb: `${city.name}, ${city.country}.`,
  };
}

const timeZoneOf = (place: DemoPlace) => CITIES.find((c) => c.key === place.city)?.timeZone ?? 'UTC';

function toSummary(place: DemoPlace, now: Date): PlaceSummary {
  const primaryType = place.types[0] ?? 'tourist_attraction';
  const info = TYPE_INFO[primaryType];
  const city = CITIES.find((c) => c.key === place.city);
  const local = localDayAndMinutes(now, timeZoneOf(place));
  return {
    provider: 'mock',
    id: place.id,
    name: place.name,
    address: city ? `${city.name}, ${city.country}` : 'Demo address',
    location: place.location,
    types: place.types,
    primaryType,
    primaryTypeLabel: info?.label ?? titleCase(primaryType.replaceAll('_', ' ')),
    rating: Number(place.rating.toFixed(1)),
    userRatingCount: place.reviews,
    priceLevel: place.priceLevel,
    photo: {
      url: `/demo/${info?.art ?? 'city'}.svg`,
      widthPx: 800,
      heightPx: 600,
      source: 'other',
      attributions: [{ name: 'Cicerone demo art' }],
    },
    openNow: isOpenAt(weeklyHours(place.hours, place.closedDays), local.day, local.minutes),
    businessStatus: 'operational',
    blurb: place.blurb,
  };
}

function toDetails(place: DemoPlace, now: Date): PlaceDetails {
  const summary = toSummary(place, now);
  const isFood = place.types.includes('food');
  return {
    ...summary,
    websiteUri: `https://example.com/places/${hashString(place.id).toString(36)}`,
    phone: '+00 000 000 000',
    openingHours: weeklyHours(place.hours, place.closedDays),
    timeZone: timeZoneOf(place),
    editorialSummary: place.blurb,
    photos: summary.photo ? [summary.photo, { ...summary.photo, url: '/demo/city.svg' }] : [],
    accessibility: { wheelchairAccessibleEntrance: hashString(place.id) % 3 !== 0 },
    attributes: isFood
      ? { servesVegetarianFood: true, reservable: place.priceLevel > 1, outdoorSeating: true }
      : { goodForChildren: true },
    attributions: ['Demo data'],
  };
}

function search(q: PlaceTextSearch): DemoPlace[] {
  const [, subject = '', area = ''] = /^(.*?)(?:,|\b(?:in|near|around)\b)(.*)$/i.exec(q.query) ?? [
    '',
    q.query,
  ];
  const city = findCityInText(q.query) ?? (q.near ? nearestCity(q.near) : undefined);
  const cityWords = new Set(city ? cityNames(city).flatMap((name) => words(name)) : []);
  const tokens = words(subject).filter((t) => !STOPWORDS.has(t) && !cityWords.has(t));
  const categories = new Set(tokens.flatMap((t) => CATEGORIES.get(t) ?? []));
  const names = tokens.filter((t) => !CATEGORIES.has(t) && !GENERIC.has(t));
  const generic = tokens.some((t) => GENERIC.has(t));

  let pool: readonly DemoPlace[] = DEMO_PLACES;
  if (city) pool = DEMO_PLACES.filter((p) => p.city === city.key);
  else if (q.near) pool = [];

  const score = (p: DemoPlace) => {
    const nameWords = words(p.name);
    const blurb = words(p.blurb);
    return names.reduce(
      (sum, t) => sum + (nameWords.includes(t) ? 5 : t.length > 4 && blurb.includes(t) ? 1 : 0),
      p.types.some((t) => categories.has(t)) ? 3 : 0,
    );
  };
  const nameFound = names.length > 0 && pool.some((p) => score({ ...p, types: [] }) > 0);
  // "Capitoline Museum" is somebody's name for a place, "vegan restaurant" is a kind of place
  const properName = (subject.match(/(^|\s)\p{Lu}/gu)?.length ?? 0) >= 2;
  const specific = !generic && names.length > 0 && !nameFound && (categories.size === 0 || properName);

  // a kind of place asked for around a point is never answered with "nothing there"
  const radius = q.radiusMeters;
  const outOfReach =
    q.near !== undefined &&
    radius !== undefined &&
    categories.size > 0 &&
    names.length === 0 &&
    !pool.some(
      (p) =>
        p.types.some((t) => categories.has(t)) && haversineMeters(q.near as LatLng, p.location) <= radius,
    );

  if (pool.length === 0 || specific || outOfReach) {
    const anchor = q.near ?? city?.location ?? hashedPoint(area.trim() || q.query);
    // degrees: wide enough to spread the pins, narrow enough to stay inside the asked radius
    const spread = q.near && radius ? Math.min(0.02, radius / 111_000) : 0.02;
    const areaName = titleCase(area.trim() || names.join(' '));
    const label = city?.name ?? (areaName || 'Local');
    const around = (name: string): LatLng => {
      const hash = hashString(normalizeText(name));
      return {
        lat: Math.min(90, Math.max(-90, anchor.lat + ((hash % 1000) / 1000 - 0.5) * spread)),
        lng: Math.min(180, Math.max(-180, anchor.lng + (((hash >>> 10) % 1000) / 1000 - 0.5) * spread)),
      };
    };
    if (names.length > 0 && !generic && (categories.size === 0 || properName)) {
      const name = titleCase(subject.trim());
      return [generated(name, [...categories][0] ?? q.type ?? 'tourist_attraction', around(name))];
    }
    let templates = TEMPLATES.filter(([, type]) => {
      const types = TYPE_INFO[type]?.types ?? [];
      if (categories.size > 0 && !types.some((t) => categories.has(t))) return false;
      return !q.type || types.includes(q.type);
    });
    const only = q.type ?? [...categories][0];
    if (templates.length === 0 && only) {
      const kind = titleCase(only.replaceAll('_', ' '));
      templates = [1, 2, 3].map((n) => [`${kind} ${n}`, only]);
    }
    return templates.map(([suffix, type]) => {
      const name = `${label} ${suffix}`;
      return generated(name, type, around(name));
    });
  }

  let matches = [...pool];
  if (categories.size > 0) matches = matches.filter((p) => p.types.some((t) => categories.has(t)));
  else if (names.length > 0) matches = matches.filter((p) => score(p) > 0);
  return matches.sort((a, b) => score(b) - score(a) || b.rating - a.rating);
}

function suggestion(place: DemoPlace): AutocompleteSuggestion {
  const city = CITIES.find((c) => c.key === place.city);
  return {
    provider: 'mock',
    placeId: place.id,
    primaryText: place.name,
    secondaryText: city ? `${city.name}, ${city.country}` : undefined,
    types: place.types,
    location: place.location,
    countryCode: city?.countryCode,
  };
}

function autocomplete(q: PlaceAutocomplete): AutocompleteSuggestion[] {
  const input = normalizeText(q.input.trim());
  if (!input) return [];
  const matches = (text: string) => normalizeText(text).includes(input);
  const nearCity = q.near ? nearestCity(q.near) : undefined;
  const anchor = q.near ?? hashedPoint(input);
  const typed = titleCase(q.input.trim());

  if (q.kind === 'destination') {
    const cities = CITIES.filter((c) => cityNames(c).some(matches) || matches(c.country))
      .sort(
        (a, b) =>
          Number(!cityNames(a).some((n) => n.startsWith(input))) -
          Number(!cityNames(b).some((n) => n.startsWith(input))),
      )
      .map((c) => ({
        provider: 'mock' as const,
        placeId: cityPlaceId(c),
        primaryText: c.name,
        secondaryText: c.country,
        types: ['locality'],
        location: c.location,
        countryCode: c.countryCode,
      }));
    if (cities.length > 0 || input.length < 3) return cities.slice(0, 8);
    return [suggestion({ ...generated(typed, 'neighborhood', anchor), types: ['locality'] })];
  }
  if (q.kind === 'lodging') return [suggestion(generated(`Hotel ${typed}`, 'lodging', anchor))];

  const source = q.kind === 'transit_hub' ? DEMO_HUBS : DEMO_PLACES;
  const found = source
    .filter((p) => matches(p.name))
    .sort(
      (a, b) => Number(b.city === nearCity?.key) - Number(a.city === nearCity?.key) || b.rating - a.rating,
    )
    .slice(0, 8);
  if (found.length > 0 || input.length < 3) return found.map(suggestion);
  return q.kind === 'transit_hub'
    ? [suggestion(generated(`${typed} Station`, 'transit_hub', anchor))]
    : [suggestion(generated(typed, 'tourist_attraction', anchor))];
}

export function createMockPlaces(ctx?: ProviderContext): PlacesProvider {
  const now = () => ctx?.now() ?? new Date();
  return {
    id: 'mock',
    content: 'full',
    autocompleteProviderId: 'mock',
    searchText(q) {
      const radius = q.radiusMeters;
      const places = search(q)
        .filter((p) => !q.type || p.types.includes(q.type))
        .filter((p) => !q.near || !radius || haversineMeters(q.near, p.location) <= radius)
        .map((p) => toSummary(p, now()))
        .filter(
          (p) => (q.minRating === undefined || (p.rating ?? 0) >= q.minRating) && (!q.openNow || p.openNow),
        );
      return Promise.resolve(places.slice(0, q.limit ?? 10));
    },
    getDetails(placeId) {
      const place = findById(placeId);
      return Promise.resolve(place ? toDetails(place, now()) : null);
    },
    autocomplete: (q) => Promise.resolve(autocomplete(q)),
    resolvePhoto(ref) {
      const art = ['landmark', 'museum', 'food', 'park', 'city', 'night'];
      return Promise.resolve(
        ref.startsWith('mock') ? `/demo/${art[hashString(ref) % art.length]}.svg` : null,
      );
    },
    attributions: () => ['Demo data'],
  };
}
