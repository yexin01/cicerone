/**
 * OpenStreetMap places: Photon for search and suggestions, Nominatim for lookups and as a second
 * opinion, Overpass for "what is around here", Wikipedia for a description and a photo.
 * Free services with strict usage limits; see `openServices.ts`.
 */
import { checkOpen } from '../../../shared/engine/hours.ts';
import { haversineMeters } from '../../../shared/engine/geo.ts';
import { nowTimeInTimeZone, parseTime, todayInTimeZone } from '../../../shared/engine/time.ts';
import type { AutocompleteSuggestion } from '../../../shared/api.ts';
import type { LatLng, OpeningHours, PlaceDetails, PlaceSummary } from '../../../shared/schemas.ts';
import { toAppError } from '../../lib/errors.ts';
import { clip } from '../../lib/prompt.ts';
import type { PlaceAutocomplete, PlaceDetailLevel, PlacesProvider, PlaceTextSearch } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { isAbortError, primaryLanguage, webUrl } from './common.ts';
import { closestName, isCalled, normalizeName, SAME_NAME, SAME_PLACE } from './nameMatch.ts';
import { parseOsmOpeningHours } from './openingHours.ts';
import { openData, type City, type OsmFeature } from './openServices.ts';
import {
  categoryForQuery,
  categoryForType,
  describeTag,
  isPhrase,
  primaryTag,
  whereInQuery,
  type PlaceCategory,
} from './osmTypes.ts';
import {
  areaMatches,
  boxAround,
  countryName,
  FAR_METERS,
  isPlausibleMatch,
  MAX_METERS,
  splitQuery,
} from './proximity.ts';
import { timeZoneAt } from './timeZone.ts';
import { WIKIPEDIA_ATTRIBUTION, wikipediaInfo, type WikipediaInfo } from './wikipedia.ts';

const OSM_ATTRIBUTION = '© OpenStreetMap contributors';
const OSM_ID = /^osm:(node|way|relation)\/([1-9]\d{0,18})$/;
const GEONAMES_ID = /^osm:geonames\/([1-9]\d{0,11})$/;
const MAX_QUERY = 200;
const MAX_AROUND_METERS = 20_000;
/**
 * Overpass cuts a list by the age of its entries, not by distance or fame, and puts points before
 * the areas that big sights are mapped as. So one question asks for several short lists, one for each
 * type of element: of smaller circles for what is closest, of much described places for a whole city.
 */
const CIRCLES = [0.15, 0.4, 1];
const SMALLEST_CIRCLE_METERS = 100;
const PER_LIST = 50;
const MUCH_DESCRIBED = '(if:count_tags()>25)';
const MUCH_DESCRIBED_PER_LIST = 100;
/** The extent of a village or a square can be tiny; its restaurants are just outside. */
const SMALLEST_AREA_METERS = 800;
const LARGEST_AREA_METERS = 60_000;
/** Fewer notable results than this, and a nearby search looks again without that filter. */
const FEW = 3;
/** Languages the public Photon server can answer in; it uses local names for the rest. */
const PHOTON_LANGUAGES = new Set(['en', 'de', 'fr']);
/** Features that are areas or roads: a search means them only when it says their whole name. */
const AREA_KEYS = new Set(['place', 'boundary', 'highway']);
/** This close to the middle of a town, a place is in it, whatever its address says. */
const IN_TOWN_METERS = 10_000;

/** Things called after the sight next to them, which nobody goes to see. */
const NO_STOPS =
  /^(public_transport=(?!station$)|railway=(stop|platform|\w+_stop|\w+_entrance|switch|signal|\w*crossing)$|highway=(bus_stop|platform|elevator|motorway|\w+_(link|junction|signals)|services?|rest_area|track|construction|proposed)|amenity=(\w*parking|(bicycle|car|motorcycle|boat)_|taxi|atm$|toilets|fuel|charging_|post_box|vending_|waste_|recycling|bench|shelter))/;
const STATIONS =
  /^(railway=(station|halt)|public_transport=station|amenity=(bus_station|ferry_terminal)|aerialway=|aeroway=)/;
/** Ways that people walk for their own sake. */
const WALKED = /^highway=(pedestrian|footway|path|steps|living_street|cycleway)$/;
/** So many of these share half their name with something else that it is mere chance. */
const BUSINESS =
  /^(shop|office|craft|healthcare)=|^building=yes$|^tourism=(hotel|hostel|motel|guest_house|apartment|chalet)$|^amenity=(restaurant|cafe|bar|pub|biergarten|fast_food|food_court|ice_cream|nightclub|pharmacy|bank|clinic|doctors|dentist|veterinary|school|kindergarten|driving_school|post_office)$/;
const SAME_BUSINESS = 0.75;

const tagOf = ({ tagKey, tagValue }: OsmFeature) => `${tagKey}=${tagValue}`;

/** Whether somebody asking for this name can mean the feature, and not what it is called after. */
function isMeant(feature: OsmFeature, name: string, score: number): boolean {
  const tag = tagOf(feature);
  if (NO_STOPS.test(tag)) return false;
  if (STATIONS.test(tag)) return isCalled(name, 'station');
  if (feature.tagKey !== 'highway' || isCalled(name, 'street', 'square')) return true;
  // the Champs-Élysées is a road as well; only Nominatim tells which ones are known
  return (score === 1 && WALKED.test(tag)) || Boolean(feature.tags.wikidata ?? feature.tags.wikipedia);
}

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
const SUGGESTIONS = 8;

const AUTOCOMPLETE_TAGS: Record<Exclude<PlaceAutocomplete['kind'], 'destination'>, string[]> = {
  place: [],
  lodging: ['tourism:hotel', 'tourism:hostel', 'tourism:guest_house', 'tourism:apartment', 'tourism:motel'],
  transit_hub: ['aeroway:aerodrome', 'railway:station', 'amenity:bus_station', 'amenity:ferry_terminal'],
};

function describe(feature: OsmFeature) {
  const tag: [string, string] | undefined =
    feature.tagKey && feature.tagValue ? [feature.tagKey, feature.tagValue] : primaryTag(feature.tags);
  return tag ? describeTag(tag[0], tag[1], feature.tags) : undefined;
}

const NUMBER_FIRST = new Set(
  'AU CA FR GB HK IE NZ US AS BL GF GP GU MF MP MQ NC NF PF PM PR RE VI WF YT'.split(' '),
);

function streetAddress({ address }: OsmFeature): string | undefined {
  const { street, housenumber, countryCode } = address;
  if (!street) return undefined;
  if (!housenumber) return street;
  return NUMBER_FIRST.has(countryCode ?? '') ? `${housenumber} ${street}` : `${street} ${housenumber}`;
}

function formatAddress(feature: OsmFeature): string | undefined {
  const { postcode, city, country } = feature.address;
  const town = [postcode, city].filter(Boolean).join(' ');
  return [streetAddress(feature), town, country].filter(Boolean).join(', ') || undefined;
}

const areasOf = ({ address }: OsmFeature) => [
  address.district,
  address.city,
  address.county,
  address.state,
  address.country,
  address.countryCode,
  countryName(address.countryCode),
];

/**
 * How well known a sight is: nothing without an encyclopedia entry, and more the more languages have
 * a name for it. Open data has no other measure.
 */
function fame({ tags }: OsmFeature): number {
  if (!tags.wikidata && !tags.wikipedia) return 0;
  return 1 + Object.keys(tags).filter((key) => key.startsWith('name:')).length;
}

/** The box around a circle as Photon and Nominatim want it. */
function viewbox(center: LatLng, radiusMeters: number): string {
  const box = boxAround(center, radiusMeters);
  return [box.west, box.south, box.east, box.north].join(',');
}

/** Where a search for a kind of place looks. */
interface SearchArea {
  center: LatLng;
  radiusMeters?: number;
  /** The best of the whole area is wanted, not what is closest to its middle. */
  whole?: boolean;
}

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

export function createOsmPlaces(ctx: ProviderContext): PlacesProvider {
  const data = openData(ctx);

  function hoursOf(feature: OsmFeature, date?: string): OpeningHours | undefined {
    const value = feature.tags.opening_hours;
    const timeZone = value ? timeZoneAt(feature.location) : null;
    if (!value || !timeZone) return undefined;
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
      // hours only come with Nominatim and Overpass answers; unknown ones are kept
      const openNow = isOpenNow(feature, hoursOf(feature));
      if (openNow !== undefined) place.openNow = openNow;
      if (q.openNow && openNow === false) continue;
      places.push(place);
      if (places.length === limit) break;
    }
    return places;
  }

  /** Drops results that are in the wrong place or, when verifying a name, not that place. */
  function relevant(features: OsmFeature[], q: PlaceTextSearch, query: string, limit: number) {
    const { name, area, region } = splitQuery(query);
    const { near, radiusMeters } = q;
    const byType = limit > 2 && categoryForQuery(query) !== undefined;
    const verifying = limit <= 2;
    const scored = features.flatMap((feature) => {
      const { location, address } = feature;
      const areas = areasOf(feature);
      const isPlausible = isPlausibleMatch({ location, areas }, { query, near, radiusMeters, verifying });
      if (!feature.name || !isPlausible) return [];
      const distance = near ? haversineMeters(near, location) : 0;
      const isInTown = near !== undefined && distance <= IN_TOWN_METERS;
      const isThere = isInTown || (area ? areaMatches(area, areas) : !near);
      // elsewhere the name of its own town tells a place from the one meant: "Duomo di Prato"
      const town = isThere ? [address.city, address.state, address.country] : [];
      const known = { types: describe(feature)?.types, areas: [area, region, ...town] };
      const closest = byType ? { score: 0 } : closestName(name, feature.names, known);
      if (AREA_KEYS.has(feature.tagKey ?? '') && closest.score < SAME_NAME) return [];
      const isBusiness = BUSINESS.test(tagOf(feature));
      const isIt =
        closest.score >= (isBusiness ? SAME_BUSINESS : SAME_PLACE) && isMeant(feature, name, closest.score);
      return [{ feature, closest, score: isIt ? closest.score : 0, distance, isBusiness, isThere }];
    });
    if (!verifying) return scored.sort((a, b) => b.score - a.score).map((s) => s.feature);

    const only = (list: typeof scored, isBetter: (found: (typeof scored)[number]) => boolean) =>
      list.some(isBetter) ? list.filter(isBetter) : list;
    let found = scored.filter((s) => s.score > 0);
    found = only(found, (s) => s.isThere);
    // what only shares words with the name is no answer next to a place that has it
    found = only(found, (s) => s.score >= SAME_NAME);
    // a pin tells which one is meant; without it a church is, and not the café that is called after it
    if (radiusMeters) found.sort((a, b) => a.distance - b.distance);
    else found = only(found, (s) => !s.isBusiness);
    return found
      .sort((a, b) => b.score - a.score)
      .map(({ feature, closest }) => ({ ...feature, name: closest.name }));
  }

  /** What a query such as "museums in Florence" names after the kind of place, if it can be found. */
  async function areaIn(query: string, q: PlaceTextSearch): Promise<SearchArea | undefined> {
    const where = whereInQuery(query);
    if (!where) return undefined;
    const { near, signal } = q;
    const { name } = splitQuery(where.place);
    // Nominatim tells every name of a place, so "Firenze" is found as well as "Florence"
    const params = { q: where.place, limit: '5', ...(near && { viewbox: viewbox(near, FAR_METERS) }) };
    try {
      const found = await data.nominatimSearch(params, primaryLanguage(q.languageCode) ?? 'en', signal);
      const area = found.find(
        (f) =>
          closestName(name, f.names).score === 1 &&
          (!near || haversineMeters(near, f.location) <= MAX_METERS),
      );
      if (!area) return undefined;
      const { location: center, boundingBox: box } = area;
      const reach = box ? haversineMeters(center, { lat: box.north, lng: box.east }) : 0;
      // the middle of a region is nowhere in particular; the trip at least is somewhere
      if (reach > LARGEST_AREA_METERS) return near ? undefined : { center };
      const { whole } = where;
      return { center, whole, ...(whole && { radiusMeters: Math.max(SMALLEST_AREA_METERS, reach) }) };
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw err;
      return undefined;
    }
  }

  async function nearby(q: PlaceTextSearch, category: PlaceCategory, area: SearchArea, limit: number) {
    const { center } = area;
    // the sights of a city are worth crossing it for; dinner is not
    const best = category.sight === true && area.whole === true;
    const reach = best ? area.radiusMeters : Math.min(area.radiusMeters ?? Infinity, category.radiusMeters);
    // a wider circle than this makes the free server give up
    const widest = Math.max(MAX_AROUND_METERS, category.radiusMeters);
    const radius = Math.round(Math.min(q.radiusMeters ?? reach ?? category.radiusMeters, widest));
    const circles = CIRCLES.map((part) => Math.round(radius * part)).filter(
      (r) => r === radius || r >= SMALLEST_CIRCLE_METERS,
    );
    const find = async (notableOnly: boolean) => {
      const required = [
        category.unnamed ? '' : '["name"]',
        notableOnly ? '["wikidata"]' : '',
        category.filter ?? '',
      ].join('');
      const list = (r: number, filter = '', most = PER_LIST) =>
        ['node', 'way', 'relation'].map((type) => {
          const around = `(around:${r},${center.lat.toFixed(5)},${center.lng.toFixed(5)})${filter}`;
          const selectors = category.tags.map((tag) => {
            const [key, value] = tag.split('=');
            return `${type}["${key}"="${value}"]${required}${around};`;
          });
          return `(${selectors.join('')});out center tags ${most};`;
        });
      const lists = best
        ? [...list(radius, MUCH_DESCRIBED, MUCH_DESCRIBED_PER_LIST), ...list(radius)]
        : circles.flatMap((r) => list(r));
      const found = await data.overpass(`[out:json][timeout:10];${lists.join('')}`, q.signal);
      return [...new Map(found.map((f) => [f.ref, f])).values()];
    };
    let features = await find(category.notableOnly ?? false);
    // a village has few famous sights: then anything of the kind will do
    if (category.notableOnly && features.length < FEW) features = [...features, ...(await find(false))];
    const language = primaryLanguage(q.languageCode) ?? 'en';
    const rank = (f: OsmFeature) => (best ? fame(f) : category.sight ? Math.min(1, fame(f)) : 0);
    const distance = (f: OsmFeature) => haversineMeters(center, f.location);
    const ordered = features
      .map((f) => ({ ...f, name: f.tags[`name:${language}`] || f.name }))
      .sort((a, b) => rank(b) - rank(a) || distance(a) - distance(b));
    return summaries(ordered, q, limit);
  }

  async function photon(
    q: PlaceTextSearch,
    query: string,
    category: PlaceCategory | undefined,
    limit: number,
  ) {
    const params = new URLSearchParams({ q: query, limit: String(Math.min(30, limit + 8)) });
    const language = primaryLanguage(q.languageCode) ?? 'en';
    if (PHOTON_LANGUAGES.has(language)) params.set('lang', language);
    if (q.near) {
      params.set('lat', String(q.near.lat));
      params.set('lon', String(q.near.lng));
      if (q.radiusMeters) params.set('bbox', viewbox(q.near, q.radiusMeters));
    }
    for (const tag of category?.tags ?? []) params.append('osm_tag', tag.replace('=', ':'));
    return data.photonSearch(params, q.signal);
  }

  async function nominatim(q: PlaceTextSearch, query: string, limit: number) {
    const params: Record<string, string> = { q: query, limit: String(Math.min(40, limit + 4)) };
    if (q.near) {
      params.viewbox = viewbox(q.near, q.radiusMeters ?? FAR_METERS);
      if (q.radiusMeters !== undefined || !splitQuery(query).area) params.bounded = '1';
    }
    return data.nominatimSearch(params, primaryLanguage(q.languageCode) ?? 'en', q.signal);
  }

  async function searchText(q: PlaceTextSearch): Promise<PlaceSummary[]> {
    const query = clip(q.query.trim(), MAX_QUERY);
    const limit = Math.min(20, Math.max(1, Math.trunc(q.limit ?? 10)));
    // asking for one or two results means looking a name up, however generic it sounds
    const fromQuery = limit > 2 ? categoryForQuery(query) : undefined;
    const typed = q.type ? categoryForType(q.type) : undefined;
    // of "ramen" and the type "restaurant" together, neither may be lost
    const category =
      typed && typed.type !== fromQuery?.type ? { ...typed, filter: fromQuery?.filter } : fromQuery;

    if (category && (!query || fromQuery)) {
      const area = (await areaIn(query, q)) ?? (q.near && { center: q.near });
      if (area) {
        const found = await nearby(q, category, area, limit);
        // "Noodle Bar, Toronto" can be a name after all, "noodles in Toronto" cannot
        if (found.length > 0 || q.type || isPhrase(query)) return found;
      }
    }
    if (!query) return [];

    let answered = false;
    let failure: unknown;
    const attempt = async (search: () => Promise<OsmFeature[]>) => {
      try {
        const found = await search();
        answered = true;
        return summaries(relevant(found, q, query, limit), q, limit);
      } catch (err) {
        if (isAbortError(err) || q.signal?.aborted) throw err;
        failure = err;
        return [];
      }
    };
    const first = await attempt(() => photon(q, query, category, limit));
    if (first.length > 0) return first;
    const second = await attempt(() => nominatim(q, query, limit));
    // "nothing found" is only true if somebody actually looked
    if (!answered) throw toAppError(failure);
    return second;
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

  async function lookup(type: string, id: string, language: string, signal?: AbortSignal) {
    let failure: unknown;
    try {
      const found = await data.nominatimLookup(`${type}/${id}`, language, signal);
      if (found) return found;
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw err;
      failure = err;
    }
    try {
      const [found] = await data.overpass(`[out:json][timeout:10];${type}(${id});out center tags;`, signal);
      if (found) return found;
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw err;
      failure ??= err;
    }
    if (failure) throw toAppError(failure);
    return null;
  }

  function attributesOf(tags: Record<string, string>): Record<string, boolean> | undefined {
    const yes = (value: string | undefined, also: string[] = []) =>
      value === 'yes' || also.includes(value ?? '') ? true : value === 'no' ? false : undefined;
    const cuisines = (tags.cuisine ?? '').split(';').map((c) => c.trim());
    const found = {
      servesVegetarianFood:
        yes(tags['diet:vegetarian'], ['only']) ??
        (cuisines.some((c) => c === 'vegetarian' || c === 'vegan') || undefined),
      servesVeganFood: yes(tags['diet:vegan'], ['only']),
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
    const id = OSM_ID.exec(placeId);
    if (!id) return null;
    const feature = await lookup(id[1]!, id[2]!, language, opts.signal);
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

  async function suggest(q: PlaceAutocomplete, input: string, language: string, tags: string[]) {
    const params = new URLSearchParams({ q: input, limit: String(SUGGESTIONS) });
    if (PHOTON_LANGUAGES.has(language)) params.set('lang', language);
    if (q.near) {
      params.set('lat', String(q.near.lat));
      params.set('lon', String(q.near.lng));
    }
    for (const tag of tags) params.append('osm_tag', tag);
    return (await data.photonSearch(params, q.signal)).flatMap(toSuggestion);
  }

  /** Towns and countries from the city table, and from the map the regions that it does not list. */
  async function suggestDestinations(q: PlaceAutocomplete, input: string, language: string) {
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
      const signal = q.signal ? AbortSignal.any([q.signal, soon]) : soon;
      const tags = failure ? [...REGION_TAGS, ...TOWN_TAGS] : REGION_TAGS;
      regions = await suggest({ ...q, signal }, input, language, tags).catch((err: unknown) => {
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

  async function autocomplete(q: PlaceAutocomplete): Promise<AutocompleteSuggestion[]> {
    const input = clip(q.input.trim(), 100);
    const language = primaryLanguage(q.languageCode) ?? 'en';
    if (q.kind === 'destination') {
      return input.length < 2 ? [] : suggestDestinations(q, input, language);
    }

    if (input.length < 3) return [];
    const found = await suggest(q, input, language, AUTOCOMPLETE_TAGS[q.kind]);
    // a rented flat is typed as its street address, which no hotel filter would find
    if (found.length > 0 || q.kind !== 'lodging' || !/\d/.test(input)) return unique(found);
    return unique(await suggest(q, input, language, []));
  }

  return {
    id: 'osm',
    content: 'full',
    searchText,
    getDetails,
    prefetch,
    autocomplete,
    // photos are direct Wikimedia addresses, so there is nothing to resolve
    resolvePhoto: () => Promise.resolve(null),
    attributions: () => [OSM_ATTRIBUTION],
  };
}
