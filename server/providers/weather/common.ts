/** What the weather providers share. */
import { dateRange, diffDays } from '../../../shared/engine/time.ts';
import type { DailyWeather, WeatherCondition } from '../../../shared/schemas.ts';

const WORDS: Record<WeatherCondition, string> = {
  clear: 'sunny',
  partly_cloudy: 'partly cloudy',
  cloudy: 'cloudy',
  fog: 'foggy',
  drizzle: 'drizzly',
  rain: 'rainy',
  heavy_rain: 'very wet',
  snow: 'snowy',
  thunderstorm: 'stormy',
  windy: 'windy',
  unknown: '',
};

function warmth(maxC: number): string {
  if (maxC >= 30) return 'Hot';
  if (maxC >= 24) return 'Warm';
  if (maxC >= 17) return 'Mild';
  if (maxC >= 9) return 'Cool';
  return maxC >= 0 ? 'Cold' : 'Freezing';
}

/** "Warm and sunny, 24° / 15°". Typical values say "Usually", so they do not read as a forecast. */
export function summarize(day: Pick<DailyWeather, 'kind' | 'condition' | 'tempMaxC' | 'tempMinC'>): string {
  const max = Math.round(day.tempMaxC);
  const word = WORDS[day.condition];
  const feel = `${warmth(max)}${word ? ` and ${word}` : ''}`;
  const text = day.kind === 'climate' ? `Usually ${feel.toLowerCase()}` : feel;
  return `${text}, ${max}° / ${Math.round(day.tempMinC)}°`;
}

export const round1 = (value: number) => Math.round(value * 10) / 10;

/** Every date of an inclusive range; empty when `end` comes first. */
export const datesBetween = (start: string, end: string) => dateRange(start, diffDays(start, end) + 1);
