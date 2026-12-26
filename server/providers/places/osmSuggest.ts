/** Suggestions while somebody types. Photon is made for it; Nominatim forbids it. */
import type { AutocompleteSuggestion } from '../../../shared/api.ts';
import { clip } from '../../lib/prompt.ts';
import type { PlaceAutocomplete } from '../../types.ts';
import { primaryLanguage } from './common.ts';
import type { OpenData, OsmFeature } from './openServices.ts';
import { createDestinationSuggestions, readDifferently } from './osmDestinations.ts';
import { describe, photonLanguage, streetAddress, viewbox } from './osmFeature.ts';

const SUGGESTIONS = 8;
/** Somebody planning a trip means what is there, or a day trip away. */
const AROUND_METERS = 75_000;
/** Fewer than this around the trip, and the rest of the world is worth a look. */
const FEW = 3;

const TAGS: Record<Exclude<PlaceAutocomplete['kind'], 'destination'>, string[]> = {
  place: [],
  lodging: ['tourism:hotel', 'tourism:hostel', 'tourism:guest_house', 'tourism:apartment', 'tourism:motel'],
  transit_hub: ['aeroway:aerodrome', 'railway:station', 'amenity:bus_station', 'amenity:ferry_terminal'],
};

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

/** Two letters say little, but two characters of Chinese, Japanese or Korean can be a whole name. */
const isShort = (input: string) =>
  [...input].length <
  (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(input) ? 2 : 3);

export function createOsmSuggestions(data: OpenData) {
  const destinations = createDestinationSuggestions(data);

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
    const around = q.near ? readDifferently(await photon(q, input, language, tags, AROUND_METERS)) : [];
    if (around.length >= FEW) return around;
    const anywhere = await photon(q, input, language, tags).catch((err: unknown) => {
      if (around.length === 0 || q.signal?.aborted) throw err;
      return [];
    });
    return readDifferently([...around, ...anywhere]).slice(0, SUGGESTIONS);
  }

  return async function autocomplete(q: PlaceAutocomplete): Promise<AutocompleteSuggestion[]> {
    const input = clip(q.input.trim(), 100);
    const language = primaryLanguage(q.languageCode) ?? 'en';
    if (q.kind === 'destination') {
      return input.length < 2 ? [] : destinations(q, { input, language, isShort: isShort(input) });
    }

    if (isShort(input)) return [];
    const found = await places(q, input, language, TAGS[q.kind]);
    // a rented flat is typed as its street address, which no hotel filter would find
    if (found.length > 0 || q.kind !== 'lodging' || !/\d/.test(input)) return found;
    return places(q, input, language, []);
  };
}
