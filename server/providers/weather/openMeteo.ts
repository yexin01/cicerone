/**
 * Open-Meteo. The forecast covers the next 16 days. The archive of past observations covers dates long
 * gone and, further ahead, "typical weather": the same calendar days over the past years.
 * `OPEN_METEO_API_KEY` switches to the commercial hosts.
 */
import { z } from 'zod';
import { addDays, diffDays, nowTimeInTimeZone, todayInTimeZone } from '../../../shared/engine/time.ts';
import type { DailyWeather, HourlyWeather, LatLng, WeatherCondition } from '../../../shared/schemas.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { AppError, throwIfAborted, toAppError } from '../../lib/errors.ts';
import type { WeatherProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { upstreamStatus } from '../places/common.ts';
import { datesBetween, round1, summarize } from './common.ts';

/** Days of forecast, today included. */
const HORIZON_DAYS = 16;
const PAST_DAYS = 7;
/** The archive runs about five days behind. */
const ARCHIVE_LAG_DAYS = 6;
const ARCHIVE_START = '1940-01-01';
const CLIMATE_YEARS = 10;
const MIN_CLIMATE_YEARS = 3;
/** Days either side of the date that count as the same time of year. */
const WINDOW_DAYS = 3;
const WET_DAY_MM = 1;
const HOUR_SECONDS = 3_600;
const DAY_SECONDS = 24 * HOUR_SECONDS;

const FORECAST_DAILY =
  'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,' +
  'uv_index_max,sunrise,sunset,wind_speed_10m_max';
const ARCHIVE_DAILY =
  'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max,sunrise,sunset';
const HOURLY = 'temperature_2m,precipitation_probability,weather_code';

/** WMO weather interpretation codes. */
const WMO: Record<number, WeatherCondition> = {
  0: 'clear',
  1: 'clear',
  2: 'partly_cloudy',
  3: 'cloudy',
  45: 'fog',
  48: 'fog',
  51: 'drizzle',
  53: 'drizzle',
  55: 'drizzle',
  56: 'drizzle',
  57: 'drizzle',
  61: 'rain',
  63: 'rain',
  65: 'heavy_rain',
  66: 'rain',
  67: 'heavy_rain',
  71: 'snow',
  73: 'snow',
  75: 'snow',
  77: 'snow',
  80: 'rain',
  81: 'rain',
  82: 'heavy_rain',
  85: 'snow',
  86: 'snow',
  95: 'thunderstorm',
  96: 'thunderstorm',
  97: 'thunderstorm',
  99: 'thunderstorm',
};

export const wmoCondition = (code: number | undefined): WeatherCondition => WMO[code ?? -1] ?? 'unknown';

const Values = z.array(z.number().nullable()).optional();
const Response = z.object({
  timezone: z.string(),
  utc_offset_seconds: z.number().default(0),
  daily: z.object({
    time: z.array(z.number()),
    weather_code: Values,
    temperature_2m_max: Values,
    temperature_2m_min: Values,
    precipitation_probability_max: Values,
    precipitation_sum: Values,
    uv_index_max: Values,
    sunrise: Values,
    sunset: Values,
    wind_speed_10m_max: Values,
  }),
  hourly: z
    .object({
      time: z.array(z.number()),
      temperature_2m: Values,
      precipitation_probability: Values,
      weather_code: Values,
    })
    .optional(),
});
type Response = z.infer<typeof Response>;

/** One day as the service reports it. */
interface Sample {
  date: string;
  code?: number;
  max?: number;
  min?: number;
  precipMm?: number;
  precipProbability?: number;
  windKph?: number;
  uvIndex?: number;
  sunrise?: number;
  sunset?: number;
}

function samples({ daily, utc_offset_seconds: offset }: Response): Sample[] {
  const at = (values: (number | null)[] | undefined, i: number) => values?.[i] ?? undefined;
  return daily.time.map((time, i) => ({
    // a day starts at local midnight; reading it at noon survives a change of clocks
    date: new Date((time + offset + DAY_SECONDS / 2) * 1000).toISOString().slice(0, 10),
    code: at(daily.weather_code, i),
    max: at(daily.temperature_2m_max, i),
    min: at(daily.temperature_2m_min, i),
    precipMm: at(daily.precipitation_sum, i),
    precipProbability: at(daily.precipitation_probability_max, i),
    windKph: at(daily.wind_speed_10m_max, i),
    uvIndex: at(daily.uv_index_max, i),
    sunrise: at(daily.sunrise, i),
    sunset: at(daily.sunset, i),
  }));
}

/** Local `HH:MM` of an instant in seconds; nothing for the placeholders of polar day and night. */
function clock(seconds: number | undefined, date: string, timeZone: string): string | undefined {
  if (seconds === undefined) return undefined;
  const near = Math.abs(seconds - Date.parse(`${date}T12:00:00Z`) / 1000) < 2 * DAY_SECONDS;
  return near ? nowTimeInTimeZone(timeZone, new Date(seconds * 1000)) : undefined;
}

/** A forecast or observed day, or nothing when the temperatures are missing. */
function toDay(sample: Sample, kind: DailyWeather['kind'], timeZone: string): DailyWeather[] {
  const { date, max, min } = sample;
  if (max === undefined || min === undefined) return [];
  const sunrise = clock(sample.sunrise, date, timeZone);
  const sunset = clock(sample.sunset, date, timeZone);
  const day: DailyWeather = {
    date,
    kind,
    condition: wmoCondition(sample.code),
    tempMaxC: max,
    tempMinC: min,
    ...(sample.precipProbability === undefined ? {} : { precipProbability: sample.precipProbability }),
    ...(sample.precipMm === undefined ? {} : { precipMm: sample.precipMm }),
    ...(sample.windKph === undefined ? {} : { windKph: sample.windKph }),
    ...(sample.uvIndex === undefined ? {} : { uvIndex: sample.uvIndex }),
    ...(sunrise ? { sunrise } : {}),
    ...(sunset ? { sunset } : {}),
  };
  return [{ ...day, summary: summarize(day) }];
}

/** The hours of each local date. */
function hoursByDate({ hourly, timezone }: Response): Map<string, HourlyWeather[]> {
  const byDate = new Map<string, HourlyWeather[]>();
  hourly?.time.forEach((seconds, i) => {
    const tempC = hourly.temperature_2m?.[i] ?? undefined;
    if (tempC === undefined) return;
    const instant = new Date(seconds * 1000);
    const date = todayInTimeZone(timezone, instant);
    const time = `${nowTimeInTimeZone(timezone, instant).slice(0, 2)}:00`;
    const hours = byDate.get(date) ?? [];
    byDate.set(date, hours);
    // the hour repeated when the clocks go back is listed once
    if (hours.at(-1)?.time === time) return;
    const chance = hourly.precipitation_probability?.[i] ?? undefined;
    hours.push({
      time,
      condition: wmoCondition(hourly.weather_code?.[i] ?? undefined),
      tempC,
      ...(chance === undefined ? {} : { precipProbability: chance }),
    });
  });
  return byDate;
}

/*
 * A page asks for the weather from several places and retries each, and typical weather takes a
 * request per year: without a memory of failures one page load asks a service that is down dozens of
 * times.
 */
const FAILURE_SECONDS = 30;
const OUTAGES_BEFORE_PAUSE = 3;
const PAUSE_MS = 30_000;

/** The service not coping, as opposed to refusing this one question. */
function isOutage(error: AppError): boolean {
  const status = upstreamStatus(error);
  return status === undefined || status === 429 || status >= 500;
}

function createClient(ctx: ProviderContext) {
  const key = ctx.env.openMeteoApiKey;
  const host = (name: 'api' | 'archive-api') => `https://${key ? 'customer-' : ''}${name}.open-meteo.com/v1`;
  const outages = { api: 0, 'archive-api': 0 };
  const pausedUntil = { api: 0, 'archive-api': 0 };

  return async function request(
    url: { name: 'api' | 'archive-api'; path: string },
    location: LatLng,
    params: Record<string, string | number>,
    ttlSeconds: number,
    signal: AbortSignal | undefined,
  ): Promise<Response> {
    const address = `${host(url.name)}/${url.path}`;
    const query = {
      // about a kilometre: the same weather, and a shared cache entry
      latitude: location.lat.toFixed(2),
      longitude: location.lng.toFixed(2),
      timezone: 'auto',
      // instants rather than local strings, so the zone's own clock changes are applied
      timeformat: 'unixtime',
      ...params,
    };
    const cacheKey = `open-meteo:${url.path}:${Object.values(query).join(':')}`;
    const failedKey = `failed:${cacheKey}`;
    const failed = await ctx.cache.get<AppError>(failedKey);
    if (failed) throw failed;
    return ctx.cache.wrap(cacheKey, ttlSeconds, async () => {
      if (Date.now() < pausedUntil[url.name]) {
        throw new AppError('upstream_error', 'The weather service is not answering.');
      }
      try {
        const data = await ctx.http.fetchJson<unknown>(address, {
          query: { ...query, ...(key ? { apikey: key } : {}) },
          signal,
          label: `open-meteo.${url.path}`,
          timeoutMs: 8_000,
          retries: 1,
        });
        outages[url.name] = 0;
        const parsed = Response.safeParse(data);
        if (parsed.success) return parsed.data;
        throw new AppError('upstream_error', 'The weather service sent an unreadable answer.', {
          cause: parsed.error,
        });
      } catch (err) {
        // a caller that left says nothing about the service
        if (signal?.aborted) throw err;
        const error = toAppError(err);
        await ctx.cache.set(failedKey, error, FAILURE_SECONDS);
        if (isOutage(error) && ++outages[url.name] >= OUTAGES_BEFORE_PAUSE) {
          outages[url.name] = 0;
          pausedUntil[url.name] = Date.now() + PAUSE_MS;
        }
        throw error;
      }
    });
  };
}

const FORECAST = { name: 'api', path: 'forecast' } as const;
const ARCHIVE = { name: 'archive-api', path: 'archive' } as const;

const utcToday = (ctx: ProviderContext) => ctx.now().toISOString().slice(0, 10);

/** The same calendar day `years` away; 29 February becomes the 28th where there is none. */
function shiftYears(date: string, years: number): string {
  const year = Number(date.slice(0, 4)) + years;
  const rest = date.slice(4);
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return `${year}${rest === '-02-29' && !leap ? '-02-28' : rest}`;
}

const mean = (values: number[]) =>
  values.length > 0 ? values.reduce((sum, v) => sum + v, 0) / values.length : undefined;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  return sorted.length % 2 === 1 ? upper : ((sorted[middle - 1] ?? 0) + upper) / 2;
}

function commonest(conditions: WeatherCondition[]): WeatherCondition {
  const counts = new Map<WeatherCondition, number>();
  for (const c of conditions) if (c !== 'unknown') counts.set(c, (counts.get(c) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'unknown';
}

interface PastYear {
  back: number;
  timeZone: string;
  days: Map<string, Sample>;
}

/** Typical weather for one date, pooled from the days around it in each past year (newest first). */
function climateDay(date: string, years: PastYear[]): DailyWeather[] {
  const pool = years.flatMap(({ back, days }) => {
    const anchor = shiftYears(date, -back);
    return Array.from({ length: 2 * WINDOW_DAYS + 1 }, (_, i) =>
      days.get(addDays(anchor, i - WINDOW_DAYS)),
    ).filter((s): s is Sample => s?.max !== undefined && s.min !== undefined);
  });
  if (pool.length === 0) return [];

  const isWet = (s: Sample) => (s.precipMm ?? 0) >= WET_DAY_MM;
  const wet = pool.filter(isWet);
  const share = wet.length / pool.length;
  const usual = share >= 0.5 ? wet : pool.filter((s) => !isWet(s));
  const wind = mean(pool.flatMap((s) => s.windKph ?? []));

  // the sun keeps its calendar, so last year's times hold
  const [newest] = years;
  const anchor = newest ? shiftYears(date, -newest.back) : date;
  const sun = newest?.days.get(anchor);
  const shift = diffDays(anchor, date) * DAY_SECONDS;
  const sunAt = (seconds: number | undefined) =>
    newest && seconds !== undefined ? clock(seconds + shift, date, newest.timeZone) : undefined;
  const sunrise = sunAt(sun?.sunrise);
  const sunset = sunAt(sun?.sunset);

  const day: DailyWeather = {
    date,
    kind: 'climate',
    condition: commonest(usual.map((s) => wmoCondition(s.code))),
    tempMaxC: round1(mean(pool.map((s) => s.max ?? 0)) ?? 0),
    tempMinC: round1(mean(pool.map((s) => s.min ?? 0)) ?? 0),
    precipProbability: Math.round(share * 100),
    precipMm: round1(median(wet.map((s) => s.precipMm ?? 0))),
    ...(wind === undefined ? {} : { windKph: round1(wind) }),
    ...(sunrise ? { sunrise } : {}),
    ...(sunset ? { sunset } : {}),
  };
  return [{ ...day, summary: summarize(day) }];
}

/** Typical weather for dates in ascending order. */
export type ClimateSource = (
  location: LatLng,
  dates: readonly string[],
  signal?: AbortSignal,
) => Promise<DailyWeather[]>;

export function createOpenMeteoClimate(ctx: ProviderContext): ClimateSource {
  const request = createClient(ctx);

  return async (location, dates, signal) => {
    const [first] = dates;
    const last = dates.at(-1);
    if (!first || !last) return [];
    const from = addDays(first, -WINDOW_DAYS);
    const to = addDays(last, WINDOW_DAYS);
    const latest = addDays(utcToday(ctx), -ARCHIVE_LAG_DAYS);
    const backs: number[] = [];
    // dates years ahead need to reach further back to find years that have happened
    for (let back = 1; back <= 2 * CLIMATE_YEARS && backs.length < CLIMATE_YEARS; back++) {
      if (shiftYears(to, -back) <= latest) backs.push(back);
    }

    let failures = 0;
    let failure: unknown;
    const found = await mapLimit(
      backs,
      3,
      async (back): Promise<PastYear[]> => {
        // an archive that keeps failing is not asked for all ten years
        if (failures >= MIN_CLIMATE_YEARS) return [];
        try {
          const data = await request(
            ARCHIVE,
            location,
            { daily: ARCHIVE_DAILY, start_date: shiftYears(from, -back), end_date: shiftYears(to, -back) },
            30 * DAY_SECONDS,
            signal,
          );
          const days = new Map(samples(data).map((s) => [s.date, s]));
          return [{ back, timeZone: data.timezone, days }];
        } catch (err) {
          throwIfAborted(signal);
          failures++;
          failure = err;
          return [];
        }
      },
      signal,
    );
    const years = found.flat();
    // one or two years would be anecdotes, not what is typical
    if (years.length < MIN_CLIMATE_YEARS) {
      if (failure !== undefined) throw failure as Error;
      return [];
    }
    return dates.flatMap((date) => climateDay(date, years));
  };
}

export function createOpenMeteoWeather(ctx: ProviderContext): WeatherProvider {
  const request = createClient(ctx);
  const climate = createOpenMeteoClimate(ctx);

  async function forecast(location: LatLng, hourly: boolean, signal: AbortSignal | undefined) {
    const data = await request(
      FORECAST,
      location,
      {
        forecast_days: HORIZON_DAYS,
        past_days: PAST_DAYS,
        daily: FORECAST_DAILY,
        ...(hourly ? { hourly: HOURLY } : {}),
      },
      HOUR_SECONDS,
      signal,
    );
    const today = todayInTimeZone(data.timezone, ctx.now());
    const hours = hoursByDate(data);
    return samples(data).flatMap((sample) =>
      toDay(sample, sample.date < today ? 'observed' : 'forecast', data.timezone).map((day) => {
        const own = hours.get(day.date);
        return own ? { ...day, hourly: own } : day;
      }),
    );
  }

  async function observed(location: LatLng, dates: string[], signal: AbortSignal | undefined) {
    const data = await request(
      ARCHIVE,
      location,
      { daily: ARCHIVE_DAILY, start_date: dates[0] ?? '', end_date: dates.at(-1) ?? '' },
      DAY_SECONDS,
      signal,
    );
    return samples(data).flatMap((sample) => toDay(sample, 'observed', data.timezone));
  }

  return {
    id: 'open-meteo',
    async getDaily({ location, start, end, hourly = false, signal }) {
      throwIfAborted(signal);
      const dates = datesBetween(start, end);
      const wanted = new Set(dates);
      const today = utcToday(ctx);
      const days = new Map<string, DailyWeather>();
      let failure: unknown;
      // one source failing leaves the days of the others
      const collect = async (work: () => Promise<DailyWeather[]>) => {
        try {
          for (const day of await work()) {
            if (wanted.has(day.date) && !days.has(day.date)) days.set(day.date, day);
          }
        } catch (err) {
          throwIfAborted(signal);
          failure = err;
        }
      };

      // a day of slack on both sides: the local date can differ from the UTC one
      if (end >= addDays(today, -PAST_DAYS - 1) && start <= addDays(today, HORIZON_DAYS)) {
        await collect(() => forecast(location, hourly, signal));
      }

      const archived = addDays(today, -ARCHIVE_LAG_DAYS);
      const missing = dates.filter((date) => !days.has(date));
      const past = missing.filter((date) => date <= archived && date >= ARCHIVE_START);
      const ahead = missing.filter((date) => date > archived);
      const rest: Promise<void>[] = [];
      if (past.length > 0) rest.push(collect(() => observed(location, past, signal)));
      if (ahead.length > 0) rest.push(collect(() => climate(location, ahead, signal)));
      await Promise.all(rest);

      if (days.size === 0 && failure !== undefined) throw failure as Error;
      return dates.flatMap((date) => days.get(date) ?? []);
    },
    attribution: () => 'Weather data by Open-Meteo.com',
  };
}
