/**
 * Google Places API (New), in two content modes:
 *
 * - `reference` (EEA terms): only place ids and coordinates are requested and returned. Names are
 *   the caller's own, opening hours come from OpenStreetMap.
 * - `full`: Google content for our own UI. Kept in memory for minutes, never written to disk.
 *
 * Coordinates may be cached for up to 30 days under the terms; we keep them one day.
 */
import { z } from 'zod';
import { API_PATHS, type AutocompleteSuggestion } from '../../../shared/api.ts';
import { haversineMeters } from '../../../shared/engine/geo.ts';
import { diffDays, isValidDate, todayInTimeZone } from '../../../shared/engine/time.ts';
import type {
  LatLng,
  OpeningHours,
  PlaceDetails,
  PlacePhoto,
  PlaceSummary,
} from '../../../shared/schemas.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { abortedError, AppError, throwIfAborted } from '../../lib/errors.ts';
import { clip } from '../../lib/prompt.ts';
import type { PlaceAutocomplete, PlaceDetailLevel, PlacesProvider, PlaceTextSearch } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { upstreamStatus } from '../upstream.ts';
import { abortable, ALWAYS_OPEN, isAbortError, languageTag, webUrl } from './common.ts';
import { lookupOsmHours } from './osmHours.ts';
import { categoryForQuery, categoryForType, isPhrase } from './osmTypes.ts';
import { boxAround, isPlausibleMatch } from './proximity.ts';
import { timeZoneAt } from './timeZone.ts';

export interface GooglePlacesOptions {
  content: 'full' | 'reference';
  autocomplete: boolean;
}

const BASE_URL = 'https://places.googleapis.com/v1';

/*
 * Field masks. A request is billed once, at the most expensive field its mask names, so every mask
 * holds exactly what its caller needs. Never build one from user input.
 */

/** Text Search Essentials (IDs Only): free of charge. */
export const SEARCH_IDS_MASK = 'places.id';
/** Place Details Essentials. The only fields `reference` mode ever asks for. */
export const LOCATION_MASK = 'id,location';

/** Place Details Pro (`id`, `location`, `movedPlaceId` and `attributions` alone would be cheaper). */
const PRO_FIELDS = [
  'id',
  'displayName',
  'formattedAddress',
  'location',
  'types',
  'primaryType',
  'primaryTypeDisplayName',
  'businessStatus',
  'movedPlaceId',
  'googleMapsUri',
  'attributions',
];
/** Place Details Enterprise (`timeZone`, `utcOffsetMinutes` and `accessibilityOptions` are Pro). */
const ENTERPRISE_FIELDS = [
  'rating',
  'userRatingCount',
  'priceLevel',
  'regularOpeningHours',
  'currentOpeningHours',
  'timeZone',
  'utcOffsetMinutes',
  'accessibilityOptions',
];
/** Place Details Enterprise + Atmosphere: yes/no facts about the place. */
const ATTRIBUTE_FIELDS = [
  'servesVegetarianFood',
  'goodForChildren',
  'goodForGroups',
  'menuForChildren',
  'reservable',
  'outdoorSeating',
  'liveMusic',
  'restroom',
  'allowsDogs',
  'dineIn',
  'takeout',
  'delivery',
] as const;
/** What a full view adds: photos (IDs Only), contact (Enterprise), prose. */
const FULL_FIELDS = [
  'photos',
  'websiteUri',
  'internationalPhoneNumber',
  'nationalPhoneNumber',
  'editorialSummary',
  'reviewSummary',
  ...ATTRIBUTE_FIELDS,
];

export const DETAILS_MASKS: Record<PlaceDetailLevel, string> = {
  basic: PRO_FIELDS.join(','),
  planning: [...PRO_FIELDS, ...ENTERPRISE_FIELDS].join(','),
  full: [...PRO_FIELDS, ...ENTERPRISE_FIELDS, ...FULL_FIELDS].join(','),
};

/** What a search result shows. */
const SUMMARY_FIELDS = [
  ...PRO_FIELDS,
  'rating',
  'userRatingCount',
  'priceLevel',
  'currentOpeningHours.openNow',
  'photos',
];

/**
 * Place Details Enterprise, for searches with one or two results. It holds everything a later
 * `planning` lookup needs (same price), so that lookup is answered from memory.
 */
export const SUMMARY_DETAILS_MASK = `${DETAILS_MASKS.planning},photos`;

/** Text Search Enterprise: the summary fields for a whole result list in one request. */
export const SEARCH_SUMMARY_MASK = SUMMARY_FIELDS.filter((field) => field !== 'movedPlaceId')
  .map((field) => `places.${field}`)
  .join(',');

const AUTOCOMPLETE_MASK = [
  'placeId',
  'text.text',
  'structuredFormat.mainText.text',
  'structuredFormat.secondaryText.text',
  'types',
]
  .map((field) => `suggestions.placePrediction.${field}`)
  .join(',');

const CONTENT_SECONDS = 600;
const LOCATION_SECONDS = 86_400;
const PHOTO_SECONDS = 300;
const NEAR_BIAS_METERS = 20_000;
const ATTRIBUTION = 'Google Maps';
const OSM_HOURS_ATTRIBUTION = 'Opening hours from OpenStreetMap (© OpenStreetMap contributors)';
const PLACE_ID = /^[A-Za-z0-9_-]{4,300}$/;
const PHOTO_NAME = /^places\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+$/;
const SESSION_TOKEN = /^[A-Za-z0-9_-]{1,36}$/;
/** Photo widths are rounded up to this, so that near-identical requests are billed once. */
const PHOTO_WIDTH_STEP = 200;
/** Longest `ref` the photo route accepts. */
const MAX_PHOTO_NAME = 600;
const MAX_PHOTOS = 5;

/** Our generic types that Google can filter a text search by (Table A). */
const INCLUDED_TYPES: Record<string, string> = {
  restaurant: 'restaurant',
  cafe: 'cafe',
  bar: 'bar',
  fast_food: 'fast_food_restaurant',
  bakery: 'bakery',
  ice_cream: 'ice_cream_shop',
  museum: 'museum',
  gallery: 'art_gallery',
  park: 'park',
  attraction: 'tourist_attraction',
  church: 'church',
  zoo: 'zoo',
  market: 'market',
  shopping: 'shopping_mall',
  theatre: 'performing_arts_theater',
  nightclub: 'night_club',
  hotel: 'lodging',
  supermarket: 'supermarket',
  pharmacy: 'pharmacy',
  atm: 'atm',
  toilets: 'public_bathroom',
  station: 'transit_station',
  airport: 'airport',
};

const AUTOCOMPLETE_TYPES: Record<PlaceAutocomplete['kind'], string[] | undefined> = {
  destination: ['(regions)'],
  lodging: ['lodging', 'hotel', 'hostel', 'bed_and_breakfast', 'guest_house'],
  transit_hub: ['airport', 'train_station', 'transit_station', 'bus_station', 'ferry_terminal'],
  place: undefined,
};

/* ------------------------------------------------------------------ */
/* Response shapes. Lenient: an odd field is dropped, not an error.    */
/* ------------------------------------------------------------------ */

const str = z.string().optional().catch(undefined);
const bool = z.boolean().optional().catch(undefined);
const list = z.array(z.unknown()).optional().catch(undefined);
const localized = z.object({ text: z.string() }).optional().catch(undefined);

const Location = z
  .object({
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
  })
  .refine((l) => l.latitude !== undefined || l.longitude !== undefined)
  // the JSON form of a protobuf message leaves out zeros
  .transform((l): LatLng => ({ lat: l.latitude ?? 0, lng: l.longitude ?? 0 }))
  .optional()
  .catch(undefined);

const Point = z.object({
  day: z.number().int().min(0).max(6).default(0),
  hour: z.number().int().min(0).max(23).default(0),
  minute: z.number().int().min(0).max(59).default(0),
  truncated: bool,
});
const Hours = z
  .object({
    openNow: bool,
    periods: z
      .array(z.object({ open: Point, close: Point.optional() }))
      .optional()
      .catch(undefined),
    weekdayDescriptions: z.array(z.string()).optional().catch(undefined),
  })
  .optional()
  .catch(undefined);
type GoogleHours = NonNullable<z.infer<typeof Hours>>;

const Place = z.object({
  id: z.string().regex(PLACE_ID),
  location: Location,
  displayName: localized,
  formattedAddress: str,
  types: z.array(z.string()).optional().catch(undefined),
  primaryType: str,
  primaryTypeDisplayName: localized,
  businessStatus: str,
  movedPlaceId: str,
  googleMapsUri: str,
  attributions: list,
  rating: z.number().min(0).max(5).optional().catch(undefined),
  userRatingCount: z.number().int().nonnegative().optional().catch(undefined),
  priceLevel: str,
  regularOpeningHours: Hours,
  currentOpeningHours: Hours,
  timeZone: z.object({ id: z.string() }).optional().catch(undefined),
  utcOffsetMinutes: z.number().int().optional().catch(undefined),
  photos: list,
  websiteUri: str,
  internationalPhoneNumber: str,
  nationalPhoneNumber: str,
  accessibilityOptions: z
    .object({
      wheelchairAccessibleEntrance: bool,
      wheelchairAccessibleParking: bool,
      wheelchairAccessibleRestroom: bool,
      wheelchairAccessibleSeating: bool,
    })
    .optional()
    .catch(undefined),
  editorialSummary: localized,
  reviewSummary: z
    .object({ text: localized, disclosureText: localized, flagContentUri: str })
    .optional()
    .catch(undefined),
  servesVegetarianFood: bool,
  goodForChildren: bool,
  goodForGroups: bool,
  menuForChildren: bool,
  reservable: bool,
  outdoorSeating: bool,
  liveMusic: bool,
  restroom: bool,
  allowsDogs: bool,
  dineIn: bool,
  takeout: bool,
  delivery: bool,
});
type GooglePlace = z.infer<typeof Place>;

const Photo = z.object({
  name: z.string().regex(PHOTO_NAME).max(MAX_PHOTO_NAME),
  widthPx: z.number().optional().catch(undefined),
  heightPx: z.number().optional().catch(undefined),
  authorAttributions: list,
});
const Author = z.object({ displayName: z.string().min(1), uri: str });
const ThirdParty = z.object({ provider: z.string().min(1) });
const SearchResponse = z.object({ places: z.array(z.unknown()).optional() });
const AutocompleteResponse = z.object({ suggestions: z.array(z.unknown()).optional() });
const Suggestion = z.object({
  placePrediction: z.object({
    placeId: z.string().regex(PLACE_ID),
    text: localized,
    structuredFormat: z.object({ mainText: localized, secondaryText: localized }).optional().catch(undefined),
    types: z.array(z.string()).optional().catch(undefined),
  }),
});
const PhotoMedia = z.object({ photoUri: z.string() });

function each<T>(schema: z.ZodType<T>, items: readonly unknown[] | undefined): T[] {
  return (items ?? []).flatMap((item) => {
    const parsed = schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

/* ------------------------------------------------------------------ */
/* Mapping                                                             */
/* ------------------------------------------------------------------ */

const PRICE_LEVELS: Record<string, number> = {
  PRICE_LEVEL_FREE: 0,
  PRICE_LEVEL_INEXPENSIVE: 1,
  PRICE_LEVEL_MODERATE: 2,
  PRICE_LEVEL_EXPENSIVE: 3,
  PRICE_LEVEL_VERY_EXPENSIVE: 4,
};

const BUSINESS_STATUS: Record<string, PlaceSummary['businessStatus']> = {
  OPERATIONAL: 'operational',
  CLOSED_TEMPORARILY: 'closed_temporarily',
  CLOSED_PERMANENTLY: 'closed_permanently',
  // not open yet, which for a visit is the same as temporarily closed
  FUTURE_OPENING: 'closed_temporarily',
};

/** Google's types for what has no door to close, of which it seldom gives hours. */
const OUTDOORS = new Set(['plaza', 'bridge', 'fountain', 'route', 'locality', 'sublocality', 'neighborhood']);

/** Google uses our day numbering; a week-long opening shows up as truncated at both ends. */
export function fromGoogleHours(hours: GoogleHours | undefined): OpeningHours | undefined {
  const periods = hours?.periods;
  if (!periods) return undefined;
  const weekdayDescriptions = hours.weekdayDescriptions;
  const [first] = periods;
  if (periods.length === 1 && first?.open.truncated && first.close?.truncated) {
    return { periods: [{ open: { day: 0, hour: 0, minute: 0 } }], weekdayDescriptions };
  }
  const point = ({ day, hour, minute }: z.infer<typeof Point>) => ({ day, hour, minute });
  return {
    periods: periods.map((p) => ({ open: point(p.open), ...(p.close ? { close: point(p.close) } : {}) })),
    weekdayDescriptions,
  };
}

function knownZone(timeZone: string | undefined): string | undefined {
  if (!timeZone) return undefined;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone;
  } catch {
    return undefined;
  }
}

const photoUrl = (name: string) => `${API_PATHS.placesPhoto}?ref=${encodeURIComponent(name)}`;

function toPhotos(raw: readonly unknown[] | undefined): PlacePhoto[] {
  return each(Photo, raw)
    .slice(0, MAX_PHOTOS)
    .map((photo) => ({
      url: photoUrl(photo.name),
      widthPx: photo.widthPx,
      heightPx: photo.heightPx,
      attributions: each(Author, photo.authorAttributions).map((author) => ({
        name: author.displayName,
        url: author.uri ? webUrl(author.uri.replace(/^\/\//, 'https://')) : undefined,
      })),
      source: 'google' as const,
    }));
}

function creditsOf(place: GooglePlace): string[] | undefined {
  const others = each(ThirdParty, place.attributions).map((a) => a.provider);
  return others.length > 0 ? [ATTRIBUTION, ...others] : undefined;
}

function toSummary(place: GooglePlace): PlaceSummary {
  return {
    provider: 'google',
    id: place.id,
    name: place.displayName?.text ?? '',
    address: place.formattedAddress,
    location: place.location,
    types: place.types,
    primaryType: place.primaryType,
    primaryTypeLabel: place.primaryTypeDisplayName?.text,
    rating: place.rating,
    userRatingCount: place.userRatingCount,
    priceLevel: PRICE_LEVELS[place.priceLevel ?? ''],
    photo: toPhotos(place.photos?.slice(0, 1))[0],
    googleMapsUri: webUrl(place.googleMapsUri),
    openNow: place.currentOpeningHours?.openNow,
    businessStatus: BUSINESS_STATUS[place.businessStatus ?? ''],
    attributions: creditsOf(place),
  };
}

/* ------------------------------------------------------------------ */
/* Provider                                                            */
/* ------------------------------------------------------------------ */

export function createGooglePlaces(ctx: ProviderContext, opts: GooglePlacesOptions): PlacesProvider {
  const reference = opts.content === 'reference';

  /** `null` means Google does not know the thing asked for. */
  async function request(
    path: string,
    init: { label: string; mask?: string; body?: unknown; signal?: AbortSignal },
  ): Promise<unknown> {
    const key = ctx.env.googleMapsServerKey;
    if (!key) throw new AppError('provider_unavailable', 'Google Places is not configured.');
    const headers: Record<string, string> = { 'X-Goog-Api-Key': key };
    if (init.mask) headers['X-Goog-FieldMask'] = init.mask;
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await ctx.http.fetchRaw(`${BASE_URL}/${path}`, {
      method: init.body === undefined ? 'GET' : 'POST',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init.signal,
      timeoutMs: 8000,
      retries: 1,
      label: init.label,
      okStatuses: [400, 401, 403, 404],
    });

    let body: unknown;
    try {
      body = await response.json();
    } catch (err) {
      if (init.signal?.aborted) throw abortedError(err);
      if (response.status === 404) return null;
      throw new AppError('upstream_error', 'Google Places sent an unreadable answer.', { cause: err });
    }
    if (response.ok) return body;
    if (response.status === 404) return null;

    const reason = z.object({ error: z.object({ status: str, message: str }) }).safeParse(body).data?.error;
    // a malformed or outdated place id is "unknown", not an outage
    if (response.status === 400 && /place ?id/i.test(reason?.message ?? '')) return null;
    // Google answers 400, not 401, to a key it does not accept
    const badKey = /api key/i.test(reason?.message ?? '');
    ctx.logger.error('Google Places refused a request', {
      service: init.label,
      status: response.status,
      reason: reason?.status,
      detail: clip((reason?.message ?? '').replaceAll(key, '[redacted]'), 300),
    });
    if (response.status === 400 && !badKey) {
      throw new AppError('upstream_error', 'Google Places could not handle that request.', {
        details: { upstreamStatus: 400 },
      });
    }
    throw new AppError(
      'provider_unavailable',
      'Google Places refused the request. Check the API key and that Places API (New) is enabled.',
    );
  }

  function parsePlace(data: unknown): GooglePlace | null {
    if (data === null) return null;
    const parsed = Place.safeParse(data);
    if (parsed.success) return parsed.data;
    throw new AppError('upstream_error', 'Google Places sent an unreadable answer.', { cause: parsed.error });
  }

  function fetchPlace(
    id: string,
    mask: string,
    query: { languageCode?: string; sessionToken?: string },
    signal?: AbortSignal,
  ): Promise<GooglePlace | null> {
    const params = new URLSearchParams();
    if (query.languageCode) params.set('languageCode', query.languageCode);
    if (query.sessionToken) params.set('sessionToken', query.sessionToken);
    const suffix = params.size > 0 ? `?${params.toString()}` : '';
    return request(`places/${encodeURIComponent(id)}${suffix}`, {
      label: 'google.places.details',
      mask,
      signal,
    }).then(parsePlace);
  }

  /**
   * Deduplicated and briefly cached. A call that closes an autocomplete session always goes to
   * Google, and its answer then serves later reads.
   */
  async function cachedPlace<T>(
    key: string,
    ttlSeconds: number,
    bypass: boolean,
    signal: AbortSignal | undefined,
    load: () => Promise<T>,
  ): Promise<T> {
    throwIfAborted(signal);
    if (!bypass) return abortable(ctx.cache.wrap(key, ttlSeconds, load), signal);
    const value = await load();
    await ctx.cache.set(key, value, ttlSeconds);
    return value;
  }

  function locationOf(id: string, signal?: AbortSignal, sessionToken?: string): Promise<LatLng | null> {
    const key = `google:location:${id}`;
    return cachedPlace(key, LOCATION_SECONDS, sessionToken !== undefined, signal, async () => {
      const place = await fetchPlace(id, LOCATION_MASK, { sessionToken }, signal);
      return place?.location ?? null;
    });
  }

  function searchBody(q: PlaceTextSearch, limit: number) {
    const category = q.type ? categoryForType(q.type) : undefined;
    const type = category?.type ?? q.type?.trim().toLowerCase() ?? '';
    const includedType = Object.hasOwn(INCLUDED_TYPES, type) ? INCLUDED_TYPES[type] : undefined;
    const textQuery = clip(q.query.trim(), 200) || category?.label || '';
    const circle = (center: LatLng, radius: number) => ({
      center: { latitude: center.lat, longitude: center.lng },
      radius: Math.min(50_000, Math.round(radius)),
    });
    const box = q.near && q.radiusMeters ? boxAround(q.near, q.radiusMeters) : undefined;
    const minRating = Math.min(5, Math.max(0, Math.floor((q.minRating ?? 0) * 2) / 2));
    return {
      textQuery,
      pageSize: limit,
      languageCode: languageTag(q.languageCode),
      includedType,
      // a radius is a hard limit, a bare position only a preference
      locationRestriction: box && {
        rectangle: {
          low: { latitude: box.south, longitude: box.west },
          high: { latitude: box.north, longitude: box.east },
        },
      },
      locationBias: q.near && !box ? { circle: circle(q.near, NEAR_BIAS_METERS) } : undefined,
      // request filters do not change what is billed
      openNow: q.openNow || undefined,
      minRating: minRating || undefined,
    };
  }

  async function textSearch(body: object, mask: string, signal?: AbortSignal): Promise<unknown[]> {
    const data = await request('places:searchText', { label: 'google.places.search', mask, body, signal });
    const parsed = SearchResponse.safeParse(data);
    if (!parsed.success) {
      throw new AppError('upstream_error', 'Google Places sent an unreadable answer.');
    }
    return parsed.data.places ?? [];
  }

  async function searchIds(body: object, signal?: AbortSignal): Promise<string[]> {
    const found = await textSearch(body, SEARCH_IDS_MASK, signal);
    return each(z.object({ id: z.string().regex(PLACE_ID) }), found).map((p) => p.id);
  }

  /** Looks up each id; one bad place must not lose the others. */
  async function lookupAll<T>(
    ids: string[],
    load: (id: string) => Promise<T | null>,
    signal?: AbortSignal,
  ): Promise<T[]> {
    const failures: unknown[] = [];
    const found = await mapLimit(
      ids,
      3,
      (id) =>
        load(id).catch((err: unknown) => {
          if (isAbortError(err) || signal?.aborted) throw err;
          failures.push(err);
          return null;
        }),
      signal,
    );
    if (ids.length > 0 && failures.length === ids.length) throw failures[0];
    return found.flatMap((value) => (value === null ? [] : [value]));
  }

  const inRadius = (q: PlaceTextSearch, location: LatLng) =>
    !q.near || !q.radiusMeters || haversineMeters(q.near, location) <= q.radiusMeters;

  const plausible = (q: PlaceTextSearch, location: LatLng, address?: string) =>
    isPlausibleMatch(
      { location, areas: address === undefined ? undefined : [address] },
      { query: q.query, near: q.near, radiusMeters: q.radiusMeters },
    );

  async function searchReferences(q: PlaceTextSearch): Promise<PlaceSummary[]> {
    const body = searchBody(q, Math.min(5, Math.max(1, Math.trunc(q.limit ?? 3))));
    if (!body.textQuery) return [];
    const ids = (await searchIds(body, q.signal)).slice(0, body.pageSize);
    const located = await lookupAll(
      ids,
      async (id) => {
        const location = await locationOf(id, q.signal);
        return location && { id, location };
      },
      q.signal,
    );
    // the caller's own words: nothing Google said is shown in this mode
    const name = body.textQuery;
    return located
      .filter((p) => inRadius(q, p.location) && plausible(q, p.location))
      .map(({ id, location }) => ({ provider: 'google', id, name, location }));
  }

  async function searchFull(q: PlaceTextSearch): Promise<PlaceSummary[]> {
    const limit = Math.min(20, Math.max(1, Math.trunc(q.limit ?? 10)));
    const body = searchBody(q, limit);
    if (!body.textQuery) return [];
    let places: GooglePlace[];
    if (limit <= 2) {
      // IDs are free, and one or two detail calls cost less than a priced search
      const ids = (await searchIds(body, q.signal)).slice(0, limit);
      const language = body.languageCode;
      places = await lookupAll(
        ids,
        (id) => {
          const key = (level: string) => `google:details:${level}:${language ?? ''}:${id}`;
          return cachedPlace(key('summary'), CONTENT_SECONDS, false, q.signal, async () => {
            const place = await fetchPlace(id, SUMMARY_DETAILS_MASK, { languageCode: language }, q.signal);
            // seeded only when fresh: copying a cached answer would extend its life
            if (place) {
              await ctx.cache.set(key('basic'), place, CONTENT_SECONDS);
              await ctx.cache.set(key('planning'), place, CONTENT_SECONDS);
            }
            return place;
          });
        },
        q.signal,
      );
    } else {
      const key = `google:search:${JSON.stringify(body)}`;
      places = await cachedPlace(key, CONTENT_SECONDS, false, q.signal, async () =>
        each(Place, await textSearch(body, SEARCH_SUMMARY_MASK, q.signal)),
      );
    }
    return places.flatMap((place) =>
      place.location &&
      inRadius(q, place.location) &&
      plausible(q, place.location, place.formattedAddress ?? '')
        ? [toSummary(place)]
        : [],
    );
  }

  async function referenceDetails(
    id: string,
    o: DetailOptions,
    sessionToken: string | undefined,
  ): Promise<PlaceDetails | null> {
    const location = await locationOf(id, o.signal, sessionToken);
    if (!location) return null;
    const name = clip(o.nameHint?.trim() ?? '', 200);
    const link = new URLSearchParams({
      api: '1',
      query: name || `${location.lat},${location.lng}`,
      query_place_id: id,
    });
    const details: PlaceDetails = {
      provider: 'google',
      id,
      name,
      location,
      timeZone: timeZoneAt(location) ?? undefined,
      googleMapsUri: `https://www.google.com/maps/search/?${link.toString()}`,
    };
    // a search phrase ("food in Rome") names no place whose hours could be found
    const phrase = isPhrase(name) && categoryForQuery(name) !== undefined;
    if (name && !phrase && (o.level === 'planning' || o.level === 'full')) {
      const found = await lookupOsmHours(ctx, { name, location, forDate: o.forDate, signal: o.signal });
      if (found) {
        details.openingHours = found.openingHours;
        details.attributions = [OSM_HOURS_ATTRIBUTION];
      }
      throwIfAborted(o.signal);
    }
    return details;
  }

  function hoursFor(place: GooglePlace, timeZone: string | undefined, forDate: string | undefined) {
    const outdoors = OUTDOORS.has(place.primaryType ?? '');
    const regular = fromGoogleHours(place.regularOpeningHours) ?? (outdoors ? ALWAYS_OPEN : undefined);
    const current = fromGoogleHours(place.currentOpeningHours);
    if (!forDate || !isValidDate(forDate) || !timeZone) return regular ?? current;
    // current hours hold this week's exceptions, which say nothing about other weeks
    const ahead = diffDays(todayInTimeZone(timeZone, ctx.now()), forDate);
    return ahead >= 0 && ahead <= 6 ? (current ?? regular) : regular;
  }

  async function fullDetails(
    id: string,
    o: DetailOptions,
    sessionToken: string | undefined,
  ): Promise<PlaceDetails | null> {
    const level = o.level ?? 'basic';
    const languageCode = languageTag(o.languageCode);
    const load = (placeId: string, token?: string) =>
      cachedPlace(
        `google:details:${level}:${languageCode ?? ''}:${placeId}`,
        CONTENT_SECONDS,
        token !== undefined,
        o.signal,
        () => fetchPlace(placeId, DETAILS_MASKS[level], { languageCode, sessionToken: token }, o.signal),
      );

    let place = await load(id, sessionToken);
    const movedTo = place?.movedPlaceId;
    if (movedTo && movedTo !== place?.id && PLACE_ID.test(movedTo)) {
      // the old entry still answers, so keep it if the new one cannot be read
      place =
        (await load(movedTo).catch((err: unknown) => {
          if (isAbortError(err) || o.signal?.aborted) throw err;
          return null;
        })) ?? place;
    }
    if (!place) return null;

    const timeZone =
      knownZone(place.timeZone?.id) ??
      (place.location ? (timeZoneAt(place.location) ?? undefined) : undefined);
    const photos = toPhotos(place.photos);
    const review = place.reviewSummary;
    const disclosure = review?.disclosureText?.text;
    // a review digest may only be shown with its disclosure
    const reviewSummary = review?.text && disclosure ? `${review.text.text} (${disclosure})` : undefined;
    const attributes = Object.fromEntries(
      ATTRIBUTE_FIELDS.flatMap((field) => (place[field] === undefined ? [] : [[field, place[field]]])),
    );
    return {
      ...toSummary(place),
      websiteUri: webUrl(place.websiteUri),
      phone: place.internationalPhoneNumber ?? place.nationalPhoneNumber,
      openingHours: hoursFor(place, timeZone, o.forDate),
      timeZone,
      utcOffsetMinutes: place.utcOffsetMinutes,
      editorialSummary: place.editorialSummary?.text,
      reviewSummary,
      reviewSummaryFlagUri: reviewSummary ? webUrl(review?.flagContentUri) : undefined,
      photos: photos.length > 0 ? photos : undefined,
      accessibility: place.accessibilityOptions,
      attributes: Object.keys(attributes).length > 0 ? attributes : undefined,
      attributions: creditsOf(place) ?? [ATTRIBUTION],
    };
  }

  interface DetailOptions {
    level?: PlaceDetailLevel;
    languageCode?: string;
    sessionToken?: string;
    nameHint?: string;
    forDate?: string;
    signal?: AbortSignal;
  }

  async function getDetails(placeId: string, o: DetailOptions = {}): Promise<PlaceDetails | null> {
    const id = placeId.replace(/^places\//, '');
    // ids of other providers, or garbage, are not worth a billed request
    if (!PLACE_ID.test(id)) return null;
    // only a session that Google autocomplete opened has anything to close
    const sessionToken =
      opts.autocomplete && o.sessionToken && SESSION_TOKEN.test(o.sessionToken) ? o.sessionToken : undefined;
    return reference ? referenceDetails(id, o, sessionToken) : fullDetails(id, o, sessionToken);
  }

  async function autocomplete(q: PlaceAutocomplete): Promise<AutocompleteSuggestion[]> {
    const input = clip(q.input.trim(), 200);
    if (!opts.autocomplete || input.length < 2) return [];
    const languageCode = languageTag(q.languageCode);
    const region = /^[a-z]{2,3}-([a-z]{2})$/i.exec(languageCode ?? '')?.[1];
    const body = {
      input,
      languageCode,
      sessionToken: q.sessionToken && SESSION_TOKEN.test(q.sessionToken) ? q.sessionToken : undefined,
      includedPrimaryTypes: AUTOCOMPLETE_TYPES[q.kind],
      locationBias: q.near && {
        circle: { center: { latitude: q.near.lat, longitude: q.near.lng }, radius: 50_000 },
      },
      // without a bias Google favours wherever our server happens to be
      regionCode: q.near ? undefined : region?.toLowerCase(),
    };
    const data = await request('places:autocomplete', {
      label: 'google.places.autocomplete',
      mask: AUTOCOMPLETE_MASK,
      body,
      signal: q.signal,
    });
    const parsed = AutocompleteResponse.safeParse(data);
    if (!parsed.success) {
      throw new AppError('upstream_error', 'Google Places sent an unreadable answer.');
    }
    return each(Suggestion, parsed.data.suggestions).flatMap(({ placePrediction: p }) => {
      const primaryText = p.structuredFormat?.mainText?.text ?? p.text?.text;
      if (!primaryText) return [];
      return [
        {
          provider: 'google' as const,
          placeId: p.placeId,
          primaryText,
          secondaryText: p.structuredFormat?.secondaryText?.text,
          types: p.types,
        },
      ];
    });
  }

  async function resolvePhoto(ref: string, maxWidthPx: number, signal?: AbortSignal): Promise<string | null> {
    if (reference || ref.length > MAX_PHOTO_NAME || !PHOTO_NAME.test(ref)) return null;
    const wanted = Math.min(4800, Math.max(1, Math.round(maxWidthPx) || 640));
    const width = Math.min(4800, Math.ceil(wanted / PHOTO_WIDTH_STEP) * PHOTO_WIDTH_STEP);
    return cachedPlace(`google:photo:${width}:${ref}`, PHOTO_SECONDS, false, signal, async () => {
      // Place Details Photos: billed per resolved image
      const data = await request(`${ref}/media?maxWidthPx=${width}&skipHttpRedirect=true`, {
        label: 'google.places.photo',
        signal,
      }).catch((err: unknown) => {
        // photo names expire, and Google may call an old one invalid rather than missing
        if (upstreamStatus(err) === 400) return null;
        throw err;
      });
      const uri = PhotoMedia.safeParse(data).data?.photoUri;
      const url = webUrl(uri);
      if (!url) return null;
      const { protocol, hostname } = new URL(url);
      return protocol === 'https:' && /\.(googleusercontent\.com|ggpht\.com)$/.test(hostname) ? url : null;
    });
  }

  return {
    id: 'google',
    content: opts.content,
    autocompleteProviderId: opts.autocomplete ? 'google' : undefined,
    searchText: reference ? searchReferences : searchFull,
    getDetails,
    autocomplete,
    resolvePhoto,
    attributions: () => [ATTRIBUTION],
  };
}
