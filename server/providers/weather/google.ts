/**
 * Google Weather API: the next ten days, hourly on request. Further ahead there is no forecast, so those
 * dates get Open-Meteo's typical weather. Answers are held in memory for an hour.
 */
import { z } from 'zod';
import { addDays, diffDays, nowTimeInTimeZone, todayInTimeZone } from '../../../shared/engine/time.ts';
import type { DailyWeather, HourlyWeather, LatLng, WeatherCondition } from '../../../shared/schemas.ts';
import { AppError, throwIfAborted } from '../../lib/errors.ts';
import type { WeatherProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { datesBetween, round1, summarize } from './common.ts';
import { createOpenMeteoClimate, type ClimateSource } from './openMeteo.ts';

const DAYS_URL = 'https://weather.googleapis.com/v1/forecast/days:lookup';
const HOURS_URL = 'https://weather.googleapis.com/v1/forecast/hours:lookup';
const HORIZON_DAYS = 10;
const MAX_HOURS = HORIZON_DAYS * 24;
const CACHE_SECONDS = 3_600;

/* Zero values are left out of the responses, hence the optional fields. */
const Temperature = z.object({ degrees: z.number().optional(), unit: z.string().optional() });
const Condition = z.object({ type: z.string().optional() });
const Precipitation = z.object({
  probability: z.object({ percent: z.number().optional() }).optional(),
  qpf: z.object({ quantity: z.number().optional(), unit: z.string().optional() }).optional(),
});
const DayPart = z.object({
  weatherCondition: Condition.optional(),
  precipitation: Precipitation.optional(),
  wind: z
    .object({ speed: z.object({ value: z.number().optional(), unit: z.string().optional() }).optional() })
    .optional(),
  uvIndex: z.number().optional(),
});
const CalendarDate = z.object({ year: z.number(), month: z.number(), day: z.number() });
const Day = z.object({
  displayDate: CalendarDate.optional(),
  daytimeForecast: DayPart.optional(),
  nighttimeForecast: DayPart.optional(),
  /** Japan and Korea have one part for the whole day. */
  fullDayForecast: DayPart.optional(),
  maxTemperature: Temperature.optional(),
  minTemperature: Temperature.optional(),
  sunEvents: z.object({ sunriseTime: z.string().optional(), sunsetTime: z.string().optional() }).optional(),
});
const DaysResponse = z.object({
  timeZone: z.object({ id: z.string() }),
  forecastDays: z.array(Day).default([]),
});
const HoursResponse = z.object({
  forecastHours: z
    .array(
      z.object({
        displayDateTime: CalendarDate.extend({ hours: z.number().optional() }).optional(),
        temperature: Temperature.optional(),
        weatherCondition: Condition.optional(),
        precipitation: Precipitation.optional(),
      }),
    )
    .default([]),
  nextPageToken: z.string().optional(),
});

/** Google's many condition types (some are whole sentences) reduced to ours; precipitation wins. */
export function googleCondition(type = ''): WeatherCondition {
  if (/THUNDER|LIGHTNING/.test(type)) return 'thunderstorm';
  if (/SNOW|SLEET/.test(type)) return 'snow';
  if (/HAIL|HEAVY|RAINSTORM/.test(type)) return 'heavy_rain';
  if (/RAIN|SHOWER/.test(type)) return 'rain';
  if (/^CLEAR|^MOSTLY_CLEAR$|^VERY_HOT$/.test(type)) return 'clear';
  if (/FOG/.test(type)) return 'fog';
  if (/WINDY/.test(type)) return 'windy';
  if (/PARTLY|PERIODICALLY_CLEAR/.test(type)) return 'partly_cloudy';
  return /CLOUD/.test(type) ? 'cloudy' : 'unknown';
}

function celsius(temperature: z.infer<typeof Temperature> | undefined): number | undefined {
  const { degrees, unit } = temperature ?? {};
  if (degrees === undefined && unit === undefined) return undefined;
  const value = degrees ?? 0;
  return round1(unit === 'FAHRENHEIT' ? ((value - 32) * 5) / 9 : value);
}

const chance = (p: z.infer<typeof Precipitation> | undefined) =>
  p?.probability ? (p.probability.percent ?? 0) : undefined;

const millimetres = (p: z.infer<typeof Precipitation> | undefined) =>
  p?.qpf ? (p.qpf.quantity ?? 0) * (p.qpf.unit === 'INCHES' ? 25.4 : 1) : undefined;

function kph(speed: { value?: number; unit?: string } | undefined): number | undefined {
  if (!speed) return undefined;
  return (speed.value ?? 0) * (speed.unit === 'MILES_PER_HOUR' ? 1.609344 : 1);
}

const defined = (values: (number | undefined)[]) => values.filter((v): v is number => v !== undefined);

const isoDate = ({ year, month, day }: z.infer<typeof CalendarDate>) =>
  `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

function localClock(instant: string | undefined, timeZone: string): string | undefined {
  const at = new Date(instant ?? Number.NaN);
  return Number.isNaN(at.getTime()) ? undefined : nowTimeInTimeZone(timeZone, at);
}

function toDay(raw: z.infer<typeof Day>, timeZone: string): DailyWeather[] {
  const tempMaxC = celsius(raw.maxTemperature);
  const tempMinC = celsius(raw.minTemperature);
  if (!raw.displayDate || tempMaxC === undefined || tempMinC === undefined) return [];

  // day and night together, or the single full-day part
  const halves = [raw.daytimeForecast, raw.nighttimeForecast].filter((part) => part !== undefined);
  const parts = halves.length > 0 ? halves : [raw.fullDayForecast ?? {}];
  const main = raw.daytimeForecast ?? raw.fullDayForecast ?? raw.nighttimeForecast;
  const chances = defined(parts.map((p) => chance(p.precipitation)));
  const amounts = defined(parts.map((p) => millimetres(p.precipitation)));
  const winds = defined(parts.map((p) => kph(p.wind?.speed)));
  const sunrise = localClock(raw.sunEvents?.sunriseTime, timeZone);
  const sunset = localClock(raw.sunEvents?.sunsetTime, timeZone);

  const day: DailyWeather = {
    date: isoDate(raw.displayDate),
    kind: 'forecast',
    condition: googleCondition(main?.weatherCondition?.type),
    tempMaxC,
    tempMinC,
    ...(chances.length > 0 ? { precipProbability: Math.max(...chances) } : {}),
    ...(amounts.length > 0 ? { precipMm: round1(amounts.reduce((sum, v) => sum + v, 0)) } : {}),
    ...(winds.length > 0 ? { windKph: round1(Math.max(...winds)) } : {}),
    ...(main?.uvIndex === undefined ? {} : { uvIndex: main.uvIndex }),
    ...(sunrise ? { sunrise } : {}),
    ...(sunset ? { sunset } : {}),
  };
  return [{ ...day, summary: summarize(day) }];
}

export function createGoogleWeather(
  ctx: ProviderContext,
  climate: ClimateSource = createOpenMeteoClimate(ctx),
): WeatherProvider {
  async function get<T>(
    url: string,
    schema: z.ZodType<T>,
    query: Record<string, string | number | undefined>,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    const data = await ctx.http.fetchJson<unknown>(url, {
      query,
      headers: { 'X-Goog-Api-Key': ctx.env.googleMapsServerKey ?? '' },
      signal,
      label: 'google.weather',
      timeoutMs: 8_000,
      retries: 1,
    });
    const parsed = schema.safeParse(data);
    if (parsed.success) return parsed.data;
    throw new AppError('upstream_error', 'The weather service sent an unreadable answer.', {
      cause: parsed.error,
    });
  }

  const at = ({ lat, lng }: LatLng) => ({
    'location.latitude': lat.toFixed(2),
    'location.longitude': lng.toFixed(2),
    unitsSystem: 'METRIC',
    languageCode: 'en',
  });

  function dailyForecast(location: LatLng, signal: AbortSignal | undefined) {
    const query = { ...at(location), days: HORIZON_DAYS, pageSize: HORIZON_DAYS };
    return ctx.cache.wrap(`google-weather:days:${Object.values(query).join(':')}`, CACHE_SECONDS, () =>
      get(DAYS_URL, DaysResponse, query, signal),
    );
  }

  /** The next `hours` hours, page by page. */
  function hourlyForecast(location: LatLng, hours: number, signal: AbortSignal | undefined) {
    const query = { ...at(location), hours, pageSize: 24 };
    return ctx.cache.wrap(
      `google-weather:hours:${Object.values(query).join(':')}`,
      CACHE_SECONDS,
      async () => {
        const byDate = new Map<string, HourlyWeather[]>();
        let pageToken: string | undefined;
        let pages = 0;
        do {
          const page = await get(HOURS_URL, HoursResponse, { ...query, pageToken }, signal);
          for (const hour of page.forecastHours) {
            const tempC = celsius(hour.temperature);
            if (!hour.displayDateTime || tempC === undefined) continue;
            const date = isoDate(hour.displayDateTime);
            const time = `${String(hour.displayDateTime.hours ?? 0).padStart(2, '0')}:00`;
            const day = byDate.get(date) ?? [];
            byDate.set(date, day);
            if (day.at(-1)?.time === time) continue;
            const percent = chance(hour.precipitation);
            day.push({
              time,
              condition: googleCondition(hour.weatherCondition?.type),
              tempC,
              ...(percent === undefined ? {} : { precipProbability: percent }),
            });
          }
          pageToken = page.nextPageToken;
        } while (pageToken && ++pages < MAX_HOURS / 24);
        return byDate;
      },
    );
  }

  return {
    id: 'google',
    async getDaily({ location, area, start, end, hourly = false, signal }) {
      throwIfAborted(signal);
      const dates = datesBetween(start, end);
      const utc = ctx.now().toISOString().slice(0, 10);
      const days = new Map<string, DailyWeather>();
      let today = utc;
      let timeZone: string | undefined;

      // a day of slack on both sides: the local date can differ from the UTC one
      if (start <= addDays(utc, HORIZON_DAYS) && end >= addDays(utc, -1)) {
        const forecast = await dailyForecast(location, signal);
        timeZone = forecast.timeZone.id;
        today = todayInTimeZone(timeZone, ctx.now());
        for (const day of forecast.forecastDays.flatMap((raw) => toDay(raw, forecast.timeZone.id))) {
          if (day.date >= start && day.date <= end) days.set(day.date, day);
        }
      }

      const horizon = addDays(today, HORIZON_DAYS - 1);
      const lastForecast = dates.findLast((date) => days.has(date));
      if (hourly && lastForecast) {
        try {
          const hours = Math.min(MAX_HOURS, Math.max(24, (diffDays(today, lastForecast) + 1) * 24));
          const byDate = await hourlyForecast(location, hours, signal);
          for (const [date, day] of days) {
            const own = byDate.get(date);
            if (own?.length) days.set(date, { ...day, hourly: own });
          }
        } catch (err) {
          // the daily values stand on their own
          throwIfAborted(signal);
          ctx.logger.warn('hourly forecast unavailable', { error: err });
        }
      }

      const beyond = dates.filter((date) => date > horizon);
      if (beyond.length > 0) {
        try {
          for (const day of await climate({ location, area }, beyond, signal)) days.set(day.date, day);
        } catch (err) {
          throwIfAborted(signal);
          // the caller fills the gap from its fallback; with nothing at all, say why
          if (days.size === 0) throw err;
        }
      }
      return dates.flatMap((date) => days.get(date) ?? []);
    },
    attribution: () => 'Weather data by Google',
  };
}
