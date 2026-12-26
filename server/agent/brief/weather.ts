/**
 * Turns daily weather into our own words. Forecast and climate days are kept apart so that typical
 * conditions are never presented as a forecast.
 */
import { formatDate } from '../../../shared/engine/time.ts';
import type { DailyWeather, WeatherCondition } from '../../../shared/schemas.ts';

const WET: ReadonlySet<WeatherCondition> = new Set(['drizzle', 'rain', 'heavy_rain', 'thunderstorm']);

const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / Math.max(1, values.length);

/** Whether the day is wet, as 0 or 1. For typical weather the share of such days on which it rains. */
function wetness({ kind, condition, precipProbability: chance, precipMm = 0 }: DailyWeather): number {
  if (kind === 'climate' && chance !== undefined) return chance / 100;
  return Number(WET.has(condition) || (chance ?? 0) >= 50 || precipMm >= 1);
}

function statsOf(days: DailyWeather[]) {
  return {
    high: mean(days.map((d) => d.tempMaxC)),
    low: mean(days.map((d) => d.tempMinC)),
    days: days.length,
    wet: days.reduce((sum, d) => sum + wetness(d), 0),
    snow: days.some((d) => d.condition === 'snow'),
    strongSun: mean(days.map((d) => d.uvIndex ?? 0)) >= 6,
  };
}

function rainWords({ wet, days }: { wet: number; days: number }): string {
  if (wet / days < 0.1) return 'mostly dry';
  if (wet / days > 0.6) return 'rain on most days';
  if (wet >= 2 && wet / days >= 0.25) return 'rain on several days';
  return 'rain on a few days';
}

function warmth(high: number): string {
  if (high < 2) return 'freezing';
  if (high < 9) return 'cold';
  if (high < 16) return 'cool';
  if (high < 23) return 'mild';
  if (high < 29) return 'warm';
  return 'hot';
}

const usable = (days: DailyWeather[]) =>
  days.filter((d) => Number.isFinite(d.tempMaxC) && Number.isFinite(d.tempMinC));

/**
 * A coarse description to steer packing advice. Temperatures are rounded to five degrees so that a
 * slightly updated forecast does not change the advice (or its cache entry).
 */
export function packingWeather(days: DailyWeather[]): string | undefined {
  const five = (value: number) => Math.round(value / 5) * 5 || 0;
  const describe = (group: DailyWeather[]) => {
    const s = statsOf(group);
    return [
      `${warmth(s.high)}, about ${five(s.low)} to ${five(s.high)} C`,
      rainWords(s),
      ...(s.snow ? ['snow possible'] : []),
      ...(s.strongSun ? ['strong sun'] : []),
    ].join(', ');
  };
  const kinds = [
    ['forecast', 'Forecast'],
    ['climate', 'Typical climate (not a forecast)'],
    ['observed', 'Recorded'],
  ] as const;
  const parts = kinds.flatMap(([kind, label]) => {
    const group = usable(days).filter((d) => d.kind === kind);
    return group.length > 0 ? [`${label} for ${group.length} trip day(s): ${describe(group)}.`] : [];
  });
  return parts.length > 0 ? parts.join(' ') : undefined;
}

/**
 * The weather line of a destination idea for one month. Climate days describe the month; when the
 * month is so close that there are hardly any, the line says forecast or recorded instead.
 */
export function monthWeatherNote(days: DailyWeather[], units: 'metric' | 'imperial'): string | undefined {
  const all = usable(days);
  const climate = all.filter((d) => d.kind === 'climate');
  const typical = climate.length >= 7;
  const forecast = all.filter((d) => d.kind === 'forecast');
  const group = typical ? climate : forecast.length > 0 ? forecast : all;
  const first = group[0];
  const last = group.at(-1);
  if (!first || !last) return undefined;

  const day = (date: string) => formatDate(date, 'en-US', { month: 'short', day: 'numeric' });
  const span = first === last ? day(first.date) : `${day(first.date)} to ${day(last.date)}`;
  let label = `Typical for ${formatDate(first.date, 'en-US', { month: 'long' })}`;
  if (!typical && first.kind === 'forecast') label = `Forecast for ${span}`;
  else if (!typical && first.kind === 'observed') label = `Recorded ${span}`;

  const s = statsOf(group);
  const degrees = (celsius: number) =>
    units === 'imperial' ? `${Math.round(celsius * 1.8 + 32)}°F` : `${Math.round(celsius) || 0}°C`;
  return `${label}: days around ${degrees(s.high)}, nights around ${degrees(s.low)}, ${rainWords(s)}.`;
}
