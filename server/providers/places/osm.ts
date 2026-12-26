/**
 * OpenStreetMap places: Nominatim for names and lookups, Photon for suggestions and as a second
 * opinion, Wikipedia for a description and a photo. Free services with strict usage limits; see
 * `openServices.ts`.
 */
import { checkOpen } from '../../../shared/engine/hours.ts';
import { nowTimeInTimeZone, parseTime, todayInTimeZone } from '../../../shared/engine/time.ts';
import type { OpeningHours, PlaceDetails, PlaceSummary } from '../../../shared/schemas.ts';
import { clip } from '../../lib/prompt.ts';
import type { PlaceDetailLevel, PlacesProvider, PlaceTextSearch } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { ALWAYS_OPEN, isAbortError, primaryLanguage, webUrl } from './common.ts';
import { normalizeName } from './nameMatch.ts';
import { parseOsmOpeningHours } from './openingHours.ts';
import { openData, type City, type OsmFeature } from './openServices.ts';
import { areaIn, placesOfKind } from './osmBrowse.ts';
import { describe, formatAddress, isOutdoors } from './osmFeature.ts';
import { placesCalled } from './osmFind.ts';
import { createOsmSuggestions } from './osmSuggest.ts';
import { categoryForQuery, categoryForType, isPhrase } from './osmTypes.ts';
import { timeZoneAt } from './timeZone.ts';
import { WIKIPEDIA_ATTRIBUTION, wikipediaInfo, type WikipediaInfo } from './wikipedia.ts';

const OSM_ATTRIBUTION = '© OpenStreetMap contributors';
const OSM_ID = /^osm:(node|way|relation)\/([1-9]\d{0,18})$/;
const GEONAMES_ID = /^osm:geonames\/([1-9]\d{0,11})$/;
const MAX_QUERY = 200;

function toSummary(feature: OsmFeature, name: string): PlaceSummary {
  const kind = describe(feature);
  return {
    provider: 'osm',
    id: `osm:${feature.ref}`,
    name,
    address: formatAddress(feature),
    location: feature.location,
    types: kind?.types,
    primaryType: kind?.primaryType,
    primaryTypeLabel: kind?.label,
  };
}

export function createOsmPlaces(ctx: ProviderContext): PlacesProvider {
  const data = openData(ctx);

  function hoursOf(feature: OsmFeature, date?: string): OpeningHours | undefined {
    const value = feature.tags.opening_hours;
    if (!value) return isOutdoors(feature) ? ALWAYS_OPEN : undefined;
    const timeZone = timeZoneAt(feature.location);
    if (!timeZone) return undefined;
    return parseOsmOpeningHours(value, {
      location: feature.location,
      timeZone,
      date: date ?? todayInTimeZone(timeZone, ctx.now()),
    });
  }

  function isOpenNow(feature: OsmFeature, hours: OpeningHours | undefined): boolean | undefined {
    const timeZone = timeZoneAt(feature.location);
    if (!hours || !timeZone) return undefined;
    const now = ctx.now();
    const minute = parseTime(nowTimeInTimeZone(timeZone, now)) ?? 0;
    const { status } = checkOpen(hours, todayInTimeZone(timeZone, now), minute, 1);
    return status === 'unknown' ? undefined : status !== 'closed';
  }

  function summaries(features: OsmFeature[], q: PlaceTextSearch, limit: number): PlaceSummary[] {
    const seen = new Set<string>();
    const places: PlaceSummary[] = [];
    for (const feature of features) {
      const name = feature.name ?? describe(feature)?.label;
      if (!name) continue;
      // the same sight is often mapped both as a point and as a building
      const { lat, lng } = feature.location;
      const twin = `${normalizeName(name)} ${lat.toFixed(3)} ${lng.toFixed(3)}`;
      if (seen.has(feature.ref) || (feature.name && seen.has(twin))) continue;
      seen.add(feature.ref).add(twin);

      const place = toSummary(feature, name);
      // Photon tells no hours; unknown ones are kept
      const openNow = isOpenNow(feature, hoursOf(feature));
      if (openNow !== undefined) place.openNow = openNow;
      if (q.openNow && openNow === false) continue;
      places.push(place);
      if (places.length === limit) break;
    }
    return places;
  }

  async function searchText(q: PlaceTextSearch): Promise<PlaceSummary[]> {
    const { near, radiusMeters, signal } = q;
    const language = primaryLanguage(q.languageCode) ?? 'en';
    const query = clip(q.query.trim(), MAX_QUERY);
    const limit = Math.min(20, Math.max(1, Math.trunc(q.limit ?? 10)));
    // asking for one or two results means looking a name up, however generic it sounds
    const verifying = limit <= 2;
    const fromQuery = verifying ? undefined : categoryForQuery(query);
    const typed = q.type ? categoryForType(q.type) : undefined;
    // of "ramen" and the type "restaurant" together, neither may be lost
    const category =
      typed && typed.type !== fromQuery?.type ? { ...typed, serves: fromQuery?.serves } : fromQuery;

    if (category && (!query || fromQuery)) {
      const search = { category, language, signal };
      const area = (await areaIn(data, query, { ...search, near })) ?? (near && { center: near });
      if (area) {
        const found = await placesOfKind(data, { ...search, area, radiusMeters, limit });
        const places = summaries(found, q, limit);
        // "Noodle Bar, Toronto" can be a name after all, "noodles in Toronto" cannot
        if (places.length > 0 || q.type || isPhrase(query)) return places;
      }
    }
    if (!query) return [];

    const wanted = { query, localName: q.localName, near, radiusMeters, verifying };
    const matches = await placesCalled(data, wanted, { kind: category, limit, language, signal });
    const found = matches.map(({ feature, name }) => (verifying ? { ...feature, name } : feature));
    return summaries(found, q, limit);
  }

  function cityDetails(city: City): PlaceDetails {
    const location = { lat: city.latitude, lng: city.longitude };
    const region = city.admin1 !== city.name ? city.admin1 : undefined;
    return {
      provider: 'osm',
      id: `osm:geonames/${city.id}`,
      name: city.name,
      address: [region, city.country].filter(Boolean).join(', ') || undefined,
      location,
      types: ['locality'],
      primaryType: 'locality',
      primaryTypeLabel: 'City',
      timeZone: timeZoneAt(location) ?? undefined,
      attributions: [OSM_ATTRIBUTION],
    };
  }

  function attributesOf(tags: Record<string, string>): Record<string, boolean> | undefined {
    const yes = (value: string | undefined, also: string[] = []) =>
      value === 'yes' || also.includes(value ?? '') ? true : value === 'no' ? false : undefined;
    const cuisines = (tags.cuisine ?? '').split(';').map((c) => c.trim());
    const found = {
      servesVegetarianFood:
        yes(tags['diet:vegetarian'], ['only']) ??
        (cuisines.some((c) => c === 'vegetarian' || c === 'vegan') || undefined),
      servesVeganFood: yes(tags['diet:vegan'], ['only']) ?? (cuisines.includes('vegan') || undefined),
      outdoorSeating: yes(tags.outdoor_seating),
      reservable: yes(tags.reservation, ['required', 'recommended']),
      takeout: yes(tags.takeaway, ['only']),
      delivery: yes(tags.delivery, ['only']),
    };
    const known = Object.entries(found).filter((e): e is [string, boolean] => e[1] !== undefined);
    return known.length > 0 ? Object.fromEntries(known) : undefined;
  }

  function accessibilityOf(tags: Record<string, string>): PlaceDetails['accessibility'] {
    // "limited" is neither yes nor no, so nothing is claimed
    const flag = (value: string | undefined) =>
      value === 'yes' || value === 'designated' ? true : value === 'no' ? false : undefined;
    const entrance = flag(tags.wheelchair);
    const restroom = flag(tags['toilets:wheelchair']);
    if (entrance === undefined && restroom === undefined) return undefined;
    return { wheelchairAccessibleEntrance: entrance, wheelchairAccessibleRestroom: restroom };
  }

  async function getDetails(
    placeId: string,
    opts: {
      level?: PlaceDetailLevel;
      languageCode?: string;
      nameHint?: string;
      forDate?: string;
      signal?: AbortSignal;
    } = {},
  ): Promise<PlaceDetails | null> {
    const language = primaryLanguage(opts.languageCode) ?? 'en';
    const geonames = GEONAMES_ID.exec(placeId);
    if (geonames) {
      const city = await data.city(geonames[1]!, language, opts.signal);
      return city ? cityDetails(city) : null;
    }
    const [, type, id] = OSM_ID.exec(placeId) ?? [];
    if (!type || !id) return null;
    const feature = await data.nominatimLookup(`${type}/${id}`, language, opts.signal, opts.level === 'full');
    if (!feature) return null;

    const { tags } = feature;
    const name = feature.name ?? opts.nameHint ?? describe(feature)?.label ?? 'Unnamed place';
    const openingHours = hoursOf(feature, opts.forDate);
    const details: PlaceDetails = {
      ...toSummary(feature, name),
      // ids are echoed as asked, so callers can compare them
      id: placeId,
      timeZone: timeZoneAt(feature.location) ?? undefined,
      websiteUri: webUrl(tags.website ?? tags['contact:website']),
      phone: (tags.phone ?? tags['contact:phone'])?.split(';')[0]?.trim().slice(0, 40) || undefined,
      openingHours,
      accessibility: accessibilityOf(tags),
      attributes: attributesOf(tags),
      attributions: [OSM_ATTRIBUTION],
    };
    // "open now" is about today, whichever day the hours above are for
    details.openNow = isOpenNow(feature, opts.forDate ? hoursOf(feature) : openingHours);

    if (opts.level === 'full') {
      // open data can hold anything, such as text that no URL can carry
      const article: WikipediaInfo = await wikipediaInfo(ctx, tags, language, opts.signal).catch(
        (err: unknown) => {
          if (isAbortError(err) || opts.signal?.aborted) throw err;
          ctx.logger.debug('no Wikipedia data', { error: err });
          return {};
        },
      );
      details.wikipediaUrl = article.url;
      details.blurb = article.blurb;
      details.editorialSummary = article.extract;
      if (article.photo) {
        details.photo = article.photo;
        details.photos = [article.photo];
      }
      if (article.extract) details.attributions?.push(WIKIPEDIA_ATTRIBUTION);
    }
    return details;
  }

  const prefetch: PlacesProvider['prefetch'] = (placeIds, { languageCode, signal } = {}) => {
    const refs = placeIds.flatMap((placeId) => {
      const [, type, id] = OSM_ID.exec(placeId) ?? [];
      return type && id ? [`${type}/${id}`] : [];
    });
    return data.nominatimPrefetch(refs, primaryLanguage(languageCode) ?? 'en', signal);
  };

  return {
    id: 'osm',
    content: 'full',
    searchText,
    getDetails,
    prefetch,
    autocomplete: createOsmSuggestions(data),
    // photos are direct Wikimedia addresses, so there is nothing to resolve
    resolvePhoto: () => Promise.resolve(null),
    attributions: () => [OSM_ATTRIBUTION],
  };
}
