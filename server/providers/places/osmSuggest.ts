/**
 * Suggestions while somebody types. Photon is made for it; Nominatim forbids it. Destinations come
 * from the city table of Open-Meteo, which ranks them by population.
 */
import type { AutocompleteSuggestion } from '../../../shared/api.ts';
import { haversineMeters } from '../../../shared/engine/geo.ts';
import { anySignal } from '../../lib/abort.ts';
import { toAppError } from '../../lib/errors.ts';
import { clip } from '../../lib/prompt.ts';
import type { PlaceAutocomplete } from '../../types.ts';
import { isAbortError, primaryLanguage } from './common.ts';
import { normalizeName } from './nameMatch.ts';
import type { City, OpenData, OsmFeature } from './openServices.ts';
import { describe, photonLanguage, streetAddress, viewbox } from './osmFeature.ts';

const SUGGESTIONS = 8;
/** Somebody planning a trip means what is there, or a day trip away. */
const AROUND_METERS = 75_000;
/** Fewer than this around the trip, and the rest of the world is worth a look. */
const FEW = 3;

/** Where people travel to that is no town. The city table lists few of these. */
const REGION_TAGS = [
  ...['country', 'state', 'region', 'province', 'county', 'island', 'archipelago'].map((v) => `place:${v}`),
  ...['boundary:national_park', 'natural:water', 'natural:peninsula', 'natural:mountain_range'],
];
const TOWN_TAGS = ['place:city', 'place:town', 'place:village'];
/** A city this large is what its name means, so the map is not asked for a region of that name. */
const LARGE_CITY = 500_000;
/** How long the towns wait for the regions: these can be queued behind the lookups of a plan. */
const REGIONS_MS = 2_000;
/** A region this close to a town of the same name is named after it: the province of Siena. */
const SAME_SPOT_METERS = 100_000;

const TAGS: Record<Exclude<PlaceAutocomplete['kind'], 'destination'>, string[]> = {
  place: [],
  lodging: ['tourism:hotel', 'tourism:hostel', 'tourism:guest_house', 'tourism:apartment', 'tourism:motel'],
  transit_hub: ['aeroway:aerodrome', 'railway:station', 'amenity:bus_station', 'amenity:ferry_terminal'],
};

function citySuggestion(city: City): AutocompleteSuggestion {
  const region = city.admin1 !== city.name ? city.admin1 : undefined;
  const country = city.country !== city.name ? city.country : undefined;
  const type = city.feature_code?.startsWith('PCL')
    ? 'country'
    : city.feature_code?.startsWith('ADM')
      ? 'administrative_area'
      : 'locality';
  return {
    provider: 'osm',
    placeId: `osm:geonames/${city.id}`,
    primaryText: city.name,
    secondaryText: [region, country].filter(Boolean).join(', ') || undefined,
    types: [type],
    location: { lat: city.latitude, lng: city.longitude },
    countryCode: city.country_code?.toUpperCase(),
  };
}

function toSuggestion(feature: OsmFeature): AutocompleteSuggestion[] {
  const { address } = feature;
  const street = streetAddress(feature);
  const primaryText = feature.name ?? street;
  if (!primaryText) return [];
  const parts = [
    feature.name ? street : undefined,
    address.district,
    address.city,
    address.state,
    address.country,
  ];
  const secondary = [...new Set(parts.filter((p): p is string => Boolean(p) && p !== primaryText))];
  return [
    {
      provider: 'osm',
      placeId: `osm:${feature.ref}`,
      primaryText,
      secondaryText: secondary.join(', ') || undefined,
      types: describe(feature)?.types,
      location: feature.location,
      countryCode: address.countryCode,
    },
  ];
}

const isSameSpot = (a: AutocompleteSuggestion, b: AutocompleteSuggestion) =>
  a.location !== undefined &&
  b.location !== undefined &&
  haversineMeters(a.location, b.location) <= SAME_SPOT_METERS;

/** Two suggestions that read the same leave no choice. */
function unique(suggestions: AutocompleteSuggestion[]): AutocompleteSuggestion[] {
  const seen = new Set<string>();
  return suggestions.filter((s) => {
    const key = `${s.primaryText}|${s.secondaryText ?? ''}`;
    return seen.has(key) ? false : (seen.add(key), true);
  });
}

export function createOsmSuggestions(data: OpenData) {
  async function photon(
    { near, signal }: Pick<PlaceAutocomplete, 'near' | 'signal'>,
    input: string,
    language: string,
    tags: readonly string[],
    withinMeters?: number,
  ) {
    const params = new URLSearchParams({
      q: input,
      limit: String(SUGGESTIONS),
      ...photonLanguage(language),
      ...(near && { lat: String(near.lat), lon: String(near.lng) }),
      ...(near && withinMeters && { bbox: viewbox(near, withinMeters) }),
    });
    for (const tag of tags) params.append('osm_tag', tag);
    return (await data.photonSearch(params, signal, true)).flatMap(toSuggestion);
  }

  /** Around the trip first. Fame counts for more than distance with Photon, so it has to be told. */
  async function places(q: PlaceAutocomplete, input: string, language: string, tags: readonly string[]) {
    const around = q.near ? unique(await photon(q, input, language, tags, AROUND_METERS)) : [];
    if (around.length >= FEW) return around;
    const anywhere = await photon(q, input, language, tags).catch((err: unknown) => {
      if (around.length === 0 || q.signal?.aborted) throw err;
      return [];
    });
    return unique([...around, ...anywhere]).slice(0, SUGGESTIONS);
  }

  /** Towns and countries from the city table, and from the map the regions that it does not list. */
  async function destinations(q: PlaceAutocomplete, input: string, language: string) {
    const params = new URLSearchParams({
      name: input,
      count: String(SUGGESTIONS),
      language,
      format: 'json',
    });
    let failure: unknown;
    const cities = await data.cities(params, q.signal).catch((err: unknown): City[] => {
      if (isAbortError(err) || q.signal?.aborted) throw err;
      failure = err;
      return [];
    });
    const wanted = ` ${normalizeName(input.split(',')[0] ?? '')}`;
    const words = (name: string) => ` ${normalizeName(name)}`;
    const isLarge = ({ name, population = 0, feature_code: code }: City) =>
      code?.startsWith('PPL') && population >= LARGE_CITY && words(name).startsWith(wanted);

    let regions: AutocompleteSuggestion[] = [];
    if (input.length >= 3 && !cities.some(isLarge)) {
      const soon = AbortSignal.timeout(REGIONS_MS);
      const signal = anySignal([q.signal, soon]);
      const tags = failure ? [...REGION_TAGS, ...TOWN_TAGS] : REGION_TAGS;
      regions = await photon({ near: q.near, signal }, input, language, tags).catch((err: unknown) => {
        if (q.signal?.aborted) throw err;
        return [];
      });
    }
    if (failure && regions.length === 0) throw toAppError(failure);

    const towns = cities.map(citySuggestion);
    const isExact = (s: AutocompleteSuggestion) => words(s.primaryText) === wanted;
    const ofItsTown = (region: AutocompleteSuggestion) =>
      towns.some((town) => words(town.primaryText) === words(region.primaryText) && isSameSpot(town, region));
    const found = regions.filter((region) => !ofItsTown(region));
    // the map also knows a place by names in other languages, which its answer does not show
    const named = found.filter((s) => words(s.primaryText).includes(wanted));
    const others = found.filter((s) => !named.includes(s));
    const all = [...named.slice(0, failure ? undefined : 3), ...towns, ...others.slice(0, 2)];
    return unique([...all.filter(isExact), ...all.filter((s) => !isExact(s))]).slice(0, SUGGESTIONS);
  }

  return async function autocomplete(q: PlaceAutocomplete): Promise<AutocompleteSuggestion[]> {
    const input = clip(q.input.trim(), 100);
    const language = primaryLanguage(q.languageCode) ?? 'en';
    if (q.kind === 'destination') {
      return input.length < 2 ? [] : destinations(q, input, language);
    }

    if (input.length < 3) return [];
    const found = await places(q, input, language, TAGS[q.kind]);
    // a rented flat is typed as its street address, which no hotel filter would find
    if (found.length > 0 || q.kind !== 'lodging' || !/\d/.test(input)) return found;
    return places(q, input, language, []);
  };
}
