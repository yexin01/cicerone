/**
 * Access to the free open-data services, shared by the places and geocoding providers.
 *
 * Their usage policies allow about one request per second for the whole application, so every
 * service has one queue, answers are cached for a day and failures for ten minutes, and a service
 * that tells us to slow down is left alone for a while.
 */
import { z } from 'zod';
import { createQueue } from '../../lib/concurrency.ts';
import { AppError, throwIfAborted, toAppError } from '../../lib/errors.ts';
import type { HttpInit } from '../../lib/http.ts';
import type { ProviderContext } from '../context.ts';
import { ownCountryCode } from '../facts/territories.ts';
import { abortable, isAbortError, upstreamStatus } from './common.ts';

const DAY_SECONDS = 86_400;
const FAILURE_SECONDS = 600;
const COOLDOWN_MS = 60_000;
/** Beyond this many waiting requests an answer would come too late to matter. */
const MAX_WAITING = 40;

class CoolingDown extends AppError {}

export interface OpenService {
  /** The cached answer for `key`, or the result of `task`, run in this service's queue. */
  cached<T>(key: string, signal: AbortSignal | undefined, task: () => Promise<T>): Promise<T>;
}

function createService(
  ctx: ProviderContext,
  name: string,
  opts: { concurrency?: number; minIntervalMs: number },
): OpenService {
  const queue = createQueue({ concurrency: opts.concurrency ?? 1, minIntervalMs: opts.minIntervalMs });
  let blockedUntil = 0;
  let waiting = 0;
  const busy = () =>
    new CoolingDown('rate_limited', 'A free map data service is busy. Please try again shortly.', {
      details: { service: name },
    });

  async function enqueue<T>(task: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    if (waiting >= MAX_WAITING || Date.now() < blockedUntil) throw busy();
    waiting++;
    try {
      return await queue.run(async () => {
        if (Date.now() < blockedUntil) throw busy();
        try {
          return await task();
        } catch (err) {
          const status = upstreamStatus(err);
          if (status === 429 || status === 403 || status === 406) {
            blockedUntil = Date.now() + COOLDOWN_MS;
            ctx.logger.warn('open data service asked us to slow down', { service: name, status });
          }
          throw err;
        }
      }, signal);
    } finally {
      waiting--;
    }
  }

  return {
    async cached<T>(key: string, signal: AbortSignal | undefined, task: () => Promise<T>): Promise<T> {
      throwIfAborted(signal);
      const cacheKey = `open:${name}:${key}`;
      // under its own key: the cache never stores what throws, and this one lives shorter
      const failedKey = `open-failed:${name}:${key}`;
      const failed = await ctx.cache.get<AppError>(failedKey);
      if (failed) throw failed;
      const work = ctx.cache.wrap<T>(cacheKey, DAY_SECONDS, async () => {
        try {
          return await enqueue(task, signal);
        } catch (err) {
          // an abort or our own cooldown says nothing about the request
          if (!isAbortError(err) && !signal?.aborted && !(err instanceof CoolingDown)) {
            await ctx.cache.set(failedKey, toAppError(err), FAILURE_SECONDS);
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

const NAME_TAGS = /^(name(:[a-z]{2,3}(-[a-z]+)?)?|alt_name|official_name|int_name|short_name|brand)$/i;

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

function fromNominatim(item: z.infer<typeof NominatimItem>, language: string | undefined): OsmFeature {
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

export interface OpenData {
  photonSearch(params: URLSearchParams, signal?: AbortSignal): Promise<OsmFeature[]>;
  photonReverse(params: URLSearchParams, signal?: AbortSignal): Promise<OsmFeature[]>;
  nominatimSearch(params: URLSearchParams, language?: string, signal?: AbortSignal): Promise<OsmFeature[]>;
  nominatimLookup(params: URLSearchParams, language?: string, signal?: AbortSignal): Promise<OsmFeature[]>;
  overpass(query: string, signal?: AbortSignal): Promise<OsmFeature[]>;
  cities(params: URLSearchParams, signal?: AbortSignal): Promise<City[]>;
  city(id: string, language: string | undefined, signal?: AbortSignal): Promise<City | null>;
  wikimedia: OpenService;
  getJson(url: string, init?: HttpInit): Promise<unknown>;
}

const base = (value: string | undefined, fallback: string, endpoint?: RegExp) => {
  const url = (value ?? fallback).replace(/\/+$/, '');
  return endpoint ? url.replace(endpoint, '') : url;
};

function createOpenData(ctx: ProviderContext): OpenData {
  const { env } = ctx;
  const photon = createService(ctx, 'photon', { minIntervalMs: 1000 });
  const nominatim = createService(ctx, 'nominatim', { minIntervalMs: 1000 });
  const overpass = createService(ctx, 'overpass', { minIntervalMs: 1000 });
  // Open-Meteo and Wikimedia publish far higher limits
  const openMeteo = createService(ctx, 'open-meteo', { concurrency: 3, minIntervalMs: 150 });
  const wikimedia = createService(ctx, 'wikimedia', { concurrency: 2, minIntervalMs: 250 });

  const photonUrl = base(env.photonUrl, 'https://photon.komoot.io', /\/api$/);
  const nominatimUrl = base(env.nominatimUrl, 'https://nominatim.openstreetmap.org', /\/search$/);
  const overpassUrl = base(env.overpassUrl, 'https://overpass-api.de/api/interpreter');
  const meteoHost = env.openMeteoApiKey ? 'customer-geocoding-api' : 'geocoding-api';
  const meteoUrl = `https://${meteoHost}.open-meteo.com/v1`;

  // retries would break the spacing the queues keep
  const getJson = (url: string, init: HttpInit = {}) =>
    ctx.http.fetchJson<unknown>(url, { retries: 0, timeoutMs: 8000, ...init });

  const photonCall = (path: string, params: URLSearchParams, signal?: AbortSignal) => {
    const url = `${photonUrl}/${path}?${params.toString()}`;
    return photon.cached(url, signal, async () => {
      const data = await getJson(url, { signal, label: `photon.${path}` });
      const { features } = parseAnswer(PhotonAnswer, data, 'photon');
      return parseEach(PhotonFeature, features).map(fromPhoton);
    });
  };

  const nominatimCall = (path: string, params: URLSearchParams, language?: string, signal?: AbortSignal) => {
    const url = `${nominatimUrl}/${path}?${params.toString()}`;
    return nominatim.cached(`${language ?? ''} ${url}`, signal, async () => {
      const data = await getJson(url, { signal, label: `nominatim.${path}` });
      const items = parseAnswer(z.array(z.unknown()), data, 'nominatim');
      return parseEach(NominatimItem, items).map((item) => fromNominatim(item, language));
    });
  };

  const cityCall = (path: 'search' | 'get', params: URLSearchParams, signal?: AbortSignal) => {
    const cacheKey = `${path}?${params.toString()}`;
    const query = new URLSearchParams(params);
    if (env.openMeteoApiKey) query.set('apikey', env.openMeteoApiKey);
    return openMeteo.cached(cacheKey, signal, async () => {
      const data = await getJson(`${meteoUrl}/${path}?${query.toString()}`, {
        signal,
        label: `open-meteo.${path}`,
        okStatuses: path === 'get' ? [404] : [],
      });
      if (path === 'get') return parseEach(City, [data]);
      return parseEach(City, parseAnswer(CityAnswer, data, 'open-meteo').results ?? []);
    });
  };

  return {
    photonSearch: (params, signal) => photonCall('api', params, signal),
    photonReverse: (params, signal) => photonCall('reverse', params, signal),
    nominatimSearch: (params, language, signal) => nominatimCall('search', params, language, signal),
    nominatimLookup: (params, language, signal) => nominatimCall('lookup', params, language, signal),
    overpass: (query, signal) =>
      overpass.cached(query, signal, async () => {
        const data = await getJson(overpassUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ data: query }).toString(),
          signal,
          timeoutMs: 15_000,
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
