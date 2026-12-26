/**
 * Access to the free open-data services, shared by the places and geocoding providers.
 *
 * The usage policies of the public servers allow about one request per second for the whole
 * application, so every service has one queue, answers are cached for a day, and a service that is
 * down or tells us to slow down is left alone for a while. Most callers have a second service to ask,
 * so one that hangs has to be given up while there is still time for that.
 */
import { z } from 'zod';
import { createQueue } from '../../lib/concurrency.ts';
import { AppError, throwIfAborted, toAppError } from '../../lib/errors.ts';
import type { HttpInit } from '../../lib/http.ts';
import type { ProviderContext } from '../context.ts';
import { ownCountryCode } from '../facts/territories.ts';
import { paceFor, type Pace } from '../pace.ts';
import { isOutage, NotAskedError, upstreamStatus } from '../upstream.ts';
import { abortable } from './common.ts';

const DAY_SECONDS = 86_400;
const REFUSAL_SECONDS = 600;
const COOLDOWN_MS = 60_000;
/** The rest after an outage; twice as long each time the service is still down after it. */
const REST_MS = 5_000;
const LONGEST_REST_MS = 60_000;

export interface OpenService {
  /**
   * The cached answer for `key`, or the result of `task`, run in this service's queue. What somebody
   * is looking at the screen for goes `first`: the many lookups of a plan can wait for it.
   */
  cached<T>(
    key: string,
    signal: AbortSignal | undefined,
    task: () => Promise<T>,
    first?: boolean,
  ): Promise<T>;
  /** Files what came along with another answer, so that it need not be asked for again. */
  remember(key: string, value: unknown): Promise<void>;
  /** Those of the keys that have no answer on file. */
  unknown(keys: readonly string[]): Promise<string[]>;
  /** Runs a request in this service's queue without filing its answer. */
  request<T>(signal: AbortSignal | undefined, task: () => Promise<T>): Promise<T>;
}

function createService(ctx: ProviderContext, name: string, pace: Pace): OpenService {
  const queue = createQueue(pace);
  /** Requests whose turn has not come, and whether they go first. */
  const waiting = new Map<AbortController, boolean>();
  let restUntil = 0;
  /** Outages in a row. After one, a single request at a time finds out whether it is over. */
  let outages = 0;
  let trying = false;

  const notAsked = () =>
    new NotAskedError('rate_limited', 'A free map data service is busy. Please try again shortly.', {
      details: { service: name },
    });

  function learnFrom(err: unknown) {
    const status = upstreamStatus(err);
    const told = status === 429 || status === 403 || status === 406;
    if (!told && !isOutage(err)) {
      // it answered: only this one request was wrong
      outages = 0;
      return;
    }
    // what was already under way when the rest began says nothing new
    if (!told && Date.now() < restUntil) return;
    const ms = told ? COOLDOWN_MS : Math.min(LONGEST_REST_MS, REST_MS * 2 ** outages);
    outages++;
    restUntil = Date.now() + ms;
    // whoever still waits is better served by the next service than at the end of the rest
    for (const turn of waiting.keys()) turn.abort();
    ctx.logger.warn('open data service left alone', { service: name, status, ms });
  }

  async function enqueue<T>(
    task: () => Promise<T>,
    signal: AbortSignal | undefined,
    first = false,
  ): Promise<T> {
    // those who go first and the others take turns
    const alike = [...waiting.values()].filter((other) => other === first).length;
    const inFront = Math.min(waiting.size, 2 * alike + 1);
    if (inFront >= pace.maxWaiting || Date.now() < restUntil || trying) throw notAsked();
    const trial = outages > 0;
    trying = trial;
    const turn = new AbortController();
    waiting.set(turn, first);
    try {
      return await queue.run(
        async () => {
          waiting.delete(turn);
          try {
            const answer = await task();
            outages = 0;
            return answer;
          } catch (err) {
            if (!signal?.aborted) learnFrom(err);
            throw err;
          }
        },
        signal ? AbortSignal.any([signal, turn.signal]) : turn.signal,
        first,
      );
    } catch (err) {
      throw turn.signal.aborted && !signal?.aborted ? notAsked() : err;
    } finally {
      waiting.delete(turn);
      if (trial) trying = false;
    }
  }

  return {
    remember: (key, value) => ctx.cache.set(`open:${name}:${key}`, value, DAY_SECONDS),
    async unknown(keys) {
      const filed = await Promise.all(keys.map((key) => ctx.cache.get(`open:${name}:${key}`)));
      return keys.filter((_, i) => filed[i] === undefined);
    },
    request: (signal, task) => abortable(enqueue(task, signal), signal),
    async cached<T>(
      key: string,
      signal: AbortSignal | undefined,
      task: () => Promise<T>,
      first?: boolean,
    ): Promise<T> {
      throwIfAborted(signal);
      const cacheKey = `open:${name}:${key}`;
      // under its own key: the cache never stores what throws, and this one lives shorter
      const refusedKey = `open-refused:${name}:${key}`;
      const refused = await ctx.cache.get<AppError>(refusedKey);
      if (refused) throw refused;
      const work = ctx.cache.wrap<T>(cacheKey, DAY_SECONDS, async () => {
        try {
          return await enqueue(task, signal, first);
        } catch (err) {
          // a refused request would be refused again; an outage says nothing about the request
          if (upstreamStatus(err) !== undefined && !isOutage(err)) {
            await ctx.cache.set(refusedKey, toAppError(err), REFUSAL_SECONDS);
          }
          throw err;
        }
      });
      return abortable(work, signal);
    },
  };
}

/* ------------------------------------------------------------------ */
/* Shared parsing                                                      */
/* ------------------------------------------------------------------ */

export function parseAnswer<T>(schema: z.ZodType<T>, data: unknown, service: string): T {
  const parsed = schema.safeParse(data);
  if (parsed.success) return parsed.data;
  throw new AppError('upstream_error', 'A data service sent an unreadable answer.', {
    details: { service },
    cause: parsed.error,
  });
}

/** The entries that match; a single broken one must not spoil the whole answer. */
export function parseEach<T>(schema: z.ZodType<T>, items: readonly unknown[]): T[] {
  return items.flatMap((item) => {
    const parsed = schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

const optionalText = z.string().optional().catch(undefined);
const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);
const textRecord = z
  .record(z.string(), z.unknown())
  .transform((record) =>
    Object.fromEntries(Object.entries(record).filter((e): e is [string, string] => typeof e[1] === 'string')),
  )
  .optional()
  .catch(undefined);

export interface OsmAddress {
  street?: string;
  housenumber?: string;
  postcode?: string;
  district?: string;
  city?: string;
  county?: string;
  state?: string;
  country?: string;
  /** ISO 3166-1; territories have their own, unlike in OpenStreetMap. */
  countryCode?: string;
}

export interface BoundingBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** One OSM object, whichever service it came from. */
export interface OsmFeature {
  /** `node/123`, `way/456` or `relation/789`. */
  ref: string;
  location: { lat: number; lng: number };
  /** In the requested language when the data has it. */
  name?: string;
  /** Every name it is known by, for matching. */
  names: string[];
  tagKey?: string;
  tagValue?: string;
  tags: Record<string, string>;
  address: OsmAddress;
  /** Photon's level: `city`, `street`, `house`... */
  level?: string;
  boundingBox?: BoundingBox;
}

function box(south: number, west: number, north: number, east: number): BoundingBox | undefined {
  const valid = [south, north].every((v) => latitude.safeParse(v).success);
  return valid && [west, east].every((v) => longitude.safeParse(v).success)
    ? { south, west, north, east }
    : undefined;
}

const NAME_TAGS =
  /^(name|alt_name|official_name|int_name|short_name|loc_name|nat_name|brand)(:[a-z]{2,3}(-[a-z]+)?)?$/i;

export function knownNames(tags: Record<string, string>): string[] {
  const values = Object.entries(tags)
    .filter(([key]) => NAME_TAGS.test(key))
    .flatMap(([, value]) => value.split(';'));
  return [...new Set(values.map((v) => v.trim()).filter(Boolean))];
}

export function localName(tags: Record<string, string>, language: string | undefined): string | undefined {
  return (language ? tags[`name:${language}`] : undefined) ?? tags.name ?? tags['name:en'];
}

/* ------------------------------------------------------------------ */
/* Photon                                                              */
/* ------------------------------------------------------------------ */

const OSM_TYPES = { N: 'node', W: 'way', R: 'relation' } as const;

const PhotonFeature = z.object({
  geometry: z.object({ coordinates: z.tuple([longitude, latitude]) }),
  properties: z.object({
    osm_type: z.enum(['N', 'W', 'R']),
    osm_id: z.number().int().positive(),
    osm_key: optionalText,
    osm_value: optionalText,
    name: optionalText,
    type: optionalText,
    street: optionalText,
    housenumber: optionalText,
    postcode: optionalText,
    district: optionalText,
    locality: optionalText,
    city: optionalText,
    county: optionalText,
    state: optionalText,
    country: optionalText,
    countrycode: optionalText,
    extent: z.array(z.number()).length(4).optional().catch(undefined),
  }),
});
const PhotonAnswer = z.object({ features: z.array(z.unknown()) });

function fromPhoton({ geometry, properties: p }: z.infer<typeof PhotonFeature>): OsmFeature {
  const [lng, lat] = geometry.coordinates;
  const [west = NaN, north = NaN, east = NaN, south = NaN] = p.extent ?? [];
  return {
    ref: `${OSM_TYPES[p.osm_type]}/${p.osm_id}`,
    location: { lat, lng },
    name: p.name,
    names: p.name ? [p.name] : [],
    tagKey: p.osm_key,
    tagValue: p.osm_value,
    tags: {},
    address: {
      street: p.street,
      housenumber: p.housenumber,
      postcode: p.postcode,
      district: p.district ?? p.locality,
      city: p.city,
      county: p.county,
      state: p.state,
      country: p.country,
      countryCode: ownCountryCode(p.countrycode, { lat, lng }),
    },
    level: p.type,
    boundingBox: box(south, west, north, east),
  };
}

/* ------------------------------------------------------------------ */
/* Nominatim                                                           */
/* ------------------------------------------------------------------ */

const NominatimItem = z.object({
  osm_type: z.enum(['node', 'way', 'relation']),
  osm_id: z.coerce.number().int().positive(),
  lat: z.coerce.number().min(-90).max(90),
  lon: z.coerce.number().min(-180).max(180),
  category: optionalText,
  class: optionalText,
  type: optionalText,
  addresstype: optionalText,
  name: optionalText,
  address: textRecord,
  extratags: textRecord,
  namedetails: textRecord,
  boundingbox: z.array(z.coerce.number()).length(4).optional().catch(undefined),
});

/** Everything an `OsmFeature` is made of, so that a search answer is as good as a lookup. */
const NOMINATIM_FIELDS = { format: 'jsonv2', addressdetails: '1', extratags: '1', namedetails: '1' };

function fromNominatim(item: z.infer<typeof NominatimItem>, language: string): OsmFeature {
  const tagKey = item.category ?? item.class;
  const names = item.namedetails ?? {};
  const address = item.address ?? {};
  const [south = NaN, north = NaN, west = NaN, east = NaN] = item.boundingbox ?? [];
  const name = localName(names, language) ?? (item.name || undefined);
  return {
    ref: `${item.osm_type}/${item.osm_id}`,
    location: { lat: item.lat, lng: item.lon },
    name,
    names: [...new Set([...(name ? [name] : []), ...knownNames(names)])],
    tagKey,
    tagValue: item.type,
    tags: { ...item.extratags, ...(tagKey && item.type ? { [tagKey]: item.type } : {}) },
    address: {
      street: address.road ?? address.pedestrian,
      housenumber: address.house_number,
      postcode: address.postcode,
      district: address.suburb ?? address.neighbourhood ?? address.city_district,
      city: address.city ?? address.town ?? address.village ?? address.municipality,
      county: address.county,
      state: address.state,
      country: address.country,
      countryCode: ownCountryCode(address.country_code, { lat: item.lat, lng: item.lon }),
    },
    level: item.addresstype,
    boundingBox: box(south, west, north, east),
  };
}

/* ------------------------------------------------------------------ */
/* Overpass                                                            */
/* ------------------------------------------------------------------ */

const OverpassElement = z.object({
  type: z.enum(['node', 'way', 'relation']),
  id: z.number().int().positive(),
  lat: latitude.optional(),
  lon: longitude.optional(),
  center: z.object({ lat: latitude, lon: longitude }).optional(),
  tags: textRecord,
});
const OverpassAnswer = z.object({ elements: z.array(z.unknown()), remark: optionalText });

function fromOverpass(element: z.infer<typeof OverpassElement>): OsmFeature[] {
  const lat = element.lat ?? element.center?.lat;
  const lng = element.lon ?? element.center?.lon;
  if (lat === undefined || lng === undefined) return [];
  const tags = element.tags ?? {};
  return [
    {
      ref: `${element.type}/${element.id}`,
      location: { lat, lng },
      name: tags.name,
      names: knownNames(tags),
      tags,
      address: {
        street: tags['addr:street'],
        housenumber: tags['addr:housenumber'],
        postcode: tags['addr:postcode'],
        city: tags['addr:city'],
        countryCode: tags['addr:country']?.toUpperCase(),
      },
    },
  ];
}

/* ------------------------------------------------------------------ */
/* Open-Meteo geocoding (GeoNames)                                     */
/* ------------------------------------------------------------------ */

const City = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1),
  latitude,
  longitude,
  country_code: optionalText,
  country: optionalText,
  admin1: optionalText,
  admin2: optionalText,
  feature_code: optionalText,
  population: z.number().optional().catch(undefined),
});
export type City = z.infer<typeof City>;
const CityAnswer = z.object({ results: z.array(z.unknown()).optional() });

/* ------------------------------------------------------------------ */
/* Clients                                                             */
/* ------------------------------------------------------------------ */

/** Every request names its own patience: see `TIMEOUTS`. */
type JsonRequest = HttpInit & { timeoutMs: number };

export interface OpenData {
  /** `first`: ahead of all who wait, see `OpenService.cached`. */
  photonSearch(params: URLSearchParams, signal?: AbortSignal, first?: boolean): Promise<OsmFeature[]>;
  photonReverse(params: URLSearchParams, signal?: AbortSignal): Promise<OsmFeature[]>;
  nominatimSearch(
    query: Record<string, string>,
    language: string,
    signal?: AbortSignal,
  ): Promise<OsmFeature[]>;
  /** One object by its `ref`, or `null` when Nominatim does not list it. */
  nominatimLookup(
    ref: string,
    language: string,
    signal?: AbortSignal,
    first?: boolean,
  ): Promise<OsmFeature | null>;
  /** Files the answers to many such lookups with one request for each fifty of them. */
  nominatimPrefetch(refs: readonly string[], language: string, signal?: AbortSignal): Promise<void>;
  overpass(query: string, signal?: AbortSignal): Promise<OsmFeature[]>;
  cities(params: URLSearchParams, signal?: AbortSignal): Promise<City[]>;
  city(id: string, language: string | undefined, signal?: AbortSignal): Promise<City | null>;
  wikimedia: OpenService;
  getJson(url: string, init: JsonRequest): Promise<unknown>;
}

const base = (value: string | undefined, fallback: string, endpoint?: RegExp) => {
  const url = (value ?? fallback).replace(/\/+$/, '');
  return endpoint ? url.replace(endpoint, '') : url;
};

/**
 * Each answers within a second as a rule. Photon and the city table are asked first and have others
 * behind them, so they get the least; an Overpass query may itself take ten seconds.
 */
const TIMEOUTS = { photon: 4_000, openMeteo: 4_000, nominatim: 6_000, overpass: 15_000 };

/** Objects that Nominatim looks up in one request. */
const LOOKUPS_AT_ONCE = 50;
/** "way/123" as Nominatim writes it: "W123". */
const osmId = (ref: string) => `${ref.charAt(0).toUpperCase()}${ref.slice(ref.indexOf('/') + 1)}`;

/** What the public servers of OpenStreetMap ask for. */
const POLITE: Pace = { concurrency: 1, minIntervalMs: 1000, maxWaiting: 40 };

function createOpenData(ctx: ProviderContext): OpenData {
  const { env } = ctx;
  const photonUrl = base(env.photonUrl, 'https://photon.komoot.io', /\/api$/);
  const nominatimUrl = base(env.nominatimUrl, 'https://nominatim.openstreetmap.org', /\/search$/);
  const overpassUrl = base(env.overpassUrl, 'https://overpass-api.de/api/interpreter');
  const meteoHost = env.openMeteoApiKey ? 'customer-geocoding-api' : 'geocoding-api';
  const meteoUrl = `https://${meteoHost}.open-meteo.com/v1`;

  // still one a second, but a slow answer does not hold up the others
  const photon = createService(ctx, 'photon', paceFor(photonUrl, { ...POLITE, concurrency: 3 }));
  const nominatim = createService(ctx, 'nominatim', paceFor(nominatimUrl, POLITE));
  const overpass = createService(ctx, 'overpass', paceFor(overpassUrl, POLITE));
  // Open-Meteo and Wikimedia publish far higher limits
  const openMeteo = createService(ctx, 'open-meteo', { concurrency: 3, minIntervalMs: 150, maxWaiting: 40 });
  const wikimedia = createService(ctx, 'wikimedia', { concurrency: 2, minIntervalMs: 250, maxWaiting: 40 });

  // retries would break the spacing the queues keep
  const getJson = (url: string, init: JsonRequest) =>
    ctx.http.fetchJson<unknown>(url, { retries: 0, ...init });

  const photonCall = (path: string, params: URLSearchParams, signal?: AbortSignal, first?: boolean) => {
    const url = `${photonUrl}/${path}?${params.toString()}`;
    const call = async () => {
      const data = await getJson(url, { signal, label: `photon.${path}`, timeoutMs: TIMEOUTS.photon });
      const { features } = parseAnswer(PhotonAnswer, data, 'photon');
      return parseEach(PhotonFeature, features).map(fromPhoton);
    };
    return photon.cached(url, signal, call, first);
  };

  const nominatimCall = async (
    path: 'search' | 'lookup',
    query: Record<string, string>,
    language: string,
    signal: AbortSignal | undefined,
  ) => {
    const params = new URLSearchParams({ ...query, ...NOMINATIM_FIELDS, 'accept-language': language });
    const data = await getJson(`${nominatimUrl}/${path}?${params.toString()}`, {
      signal,
      label: `nominatim.${path}`,
      timeoutMs: TIMEOUTS.nominatim,
    });
    const items = parseAnswer(z.array(z.unknown()), data, 'nominatim');
    return parseEach(NominatimItem, items).map((item) => fromNominatim(item, language));
  };

  const cityCall = (path: 'search' | 'get', params: URLSearchParams, signal?: AbortSignal) => {
    const cacheKey = `${path}?${params.toString()}`;
    const query = new URLSearchParams(params);
    if (env.openMeteoApiKey) query.set('apikey', env.openMeteoApiKey);
    return openMeteo.cached(cacheKey, signal, async () => {
      const data = await getJson(`${meteoUrl}/${path}?${query.toString()}`, {
        signal,
        label: `open-meteo.${path}`,
        timeoutMs: TIMEOUTS.openMeteo,
        // an id it does not know is a "bad request" to this service
        okStatuses: path === 'get' ? [400, 404] : [],
      });
      if (path === 'get') return parseEach(City, [data]);
      return parseEach(City, parseAnswer(CityAnswer, data, 'open-meteo').results ?? []);
    });
  };

  return {
    photonSearch: (params, signal, first) => photonCall('api', params, signal, first),
    photonReverse: (params, signal) => photonCall('reverse', params, signal),
    nominatimSearch: (query, language, signal) =>
      nominatim.cached(`search ${language} ${JSON.stringify(query)}`, signal, async () => {
        const found = await nominatimCall('search', query, language, signal);
        // the details of a place are asked for right after it was found
        await Promise.all(found.map((f) => nominatim.remember(`${language} ${f.ref}`, f)));
        return found;
      }),
    nominatimLookup(ref, language, signal, first) {
      const call = async () => {
        const [found] = await nominatimCall('lookup', { osm_ids: osmId(ref) }, language, signal);
        return found ?? null;
      };
      return nominatim.cached(`${language} ${ref}`, signal, call, first);
    },
    async nominatimPrefetch(refs, language, signal) {
      const keyOf = (ref: string) => `${language} ${ref}`;
      const wanted = new Map([...new Set(refs)].map((ref) => [keyOf(ref), ref]));
      const missing = (await nominatim.unknown([...wanted.keys()])).map((key) => wanted.get(key) ?? '');
      // a single one gains nothing
      for (let i = 0; i < missing.length - 1; i += LOOKUPS_AT_ONCE) {
        const some = missing.slice(i, i + LOOKUPS_AT_ONCE);
        const found = await nominatim.request(signal, () =>
          nominatimCall('lookup', { osm_ids: some.map(osmId).join(',') }, language, signal),
        );
        const byRef = new Map(found.map((feature) => [feature.ref, feature]));
        await Promise.all(some.map((ref) => nominatim.remember(keyOf(ref), byRef.get(ref) ?? null)));
      }
    },
    overpass: (query, signal) =>
      overpass.cached(query, signal, async () => {
        const data = await getJson(overpassUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ data: query }).toString(),
          signal,
          timeoutMs: TIMEOUTS.overpass,
          label: 'overpass.query',
        });
        const { elements, remark } = parseAnswer(OverpassAnswer, data, 'overpass');
        // a query that ran out of time still answers 200, with a partial or empty list
        if (remark && /runtime error/i.test(remark)) {
          throw new AppError('upstream_error', 'A map data service could not finish the search.');
        }
        return parseEach(OverpassElement, elements).flatMap(fromOverpass);
      }),
    cities: (params, signal) => cityCall('search', params, signal),
    async city(id, language, signal) {
      const params = new URLSearchParams({ id, ...(language ? { language } : {}) });
      const [found] = await cityCall('get', params, signal);
      return found ?? null;
    },
    wikimedia,
    getJson,
  };
}

const instances = new WeakMap<ProviderContext, OpenData>();

/** One set of queues per server: every provider built from the same context shares it. */
export function openData(ctx: ProviderContext): OpenData {
  let data = instances.get(ctx);
  if (!data) {
    data = createOpenData(ctx);
    instances.set(ctx, data);
  }
  return data;
}
