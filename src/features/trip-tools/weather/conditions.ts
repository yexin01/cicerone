/** What a day's weather means for a plan. */

import {
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Sun,
  Wind,
  type LucideIcon,
} from 'lucide-react';
import type { DistanceUnits } from '../../../lib/stores/ui.ts';
import { formatDate } from '../../../../shared/engine/time.ts';
import type { Activity, DailyWeather, DayPlan, Itinerary } from '../../../../shared/schemas.ts';

export const CONDITIONS: Record<DailyWeather['condition'], { label: string; Icon: LucideIcon }> = {
  clear: { label: 'Clear', Icon: Sun },
  partly_cloudy: { label: 'Partly cloudy', Icon: CloudSun },
  cloudy: { label: 'Cloudy', Icon: Cloud },
  fog: { label: 'Fog', Icon: CloudFog },
  drizzle: { label: 'Drizzle', Icon: CloudDrizzle },
  rain: { label: 'Rain', Icon: CloudRain },
  heavy_rain: { label: 'Heavy rain', Icon: CloudRain },
  snow: { label: 'Snow', Icon: CloudSnow },
  thunderstorm: { label: 'Thunderstorms', Icon: CloudLightning },
  windy: { label: 'Windy', Icon: Wind },
  unknown: { label: 'Conditions unknown', Icon: Cloud },
};

/** A climate normal is not a forecast, and is never worded like one. */
export const KINDS: Record<DailyWeather['kind'], { label: string; explain: string }> = {
  forecast: { label: 'Forecast', explain: 'A forecast for this date. It can still change.' },
  climate: {
    label: 'Typical weather',
    explain: 'Not a forecast: what this time of year is usually like, from past years.',
  },
  observed: { label: 'Recorded', explain: 'What the weather was on this date.' },
};

export type Concern = 'storm' | 'snow' | 'rain' | 'heat' | 'cold' | 'wind';

const RAIN_CHANCE = 60;
const HOT_C = 34;
const FREEZING_C = 0;
const STRONG_WIND_KPH = 50;

/** The one thing about the day that might change plans, if anything. */
export function concernOf(weather: DailyWeather): Concern | null {
  if (weather.condition === 'thunderstorm') return 'storm';
  if (weather.condition === 'snow') return 'snow';
  if (
    weather.condition === 'rain' ||
    weather.condition === 'heavy_rain' ||
    (weather.precipProbability ?? 0) >= RAIN_CHANCE
  ) {
    return 'rain';
  }
  if (weather.tempMaxC >= HOT_C) return 'heat';
  if (weather.tempMaxC <= FREEZING_C) return 'cold';
  if (weather.condition === 'windy' || (weather.windKph ?? 0) >= STRONG_WIND_KPH) return 'wind';
  return null;
}

interface ConcernText {
  /** For a forecast or a record; `usual` for a climate normal. */
  now: string;
  usual: string;
  ask: string;
  button: string;
}

export const CONCERNS: Record<Concern, ConcernText> = {
  storm: {
    now: 'Thunderstorms are expected',
    usual: 'Thunderstorms are common around this date',
    ask: 'Make it work in a storm: swap the outdoor stops for indoor ones nearby.',
    button: 'Ask Cicerone for a rainy-day version',
  },
  snow: {
    now: 'Snow is expected',
    usual: 'Snow is common around this date',
    ask: 'Make it work in snow: swap the outdoor stops for indoor ones nearby.',
    button: 'Ask Cicerone for a snow-day version',
  },
  rain: {
    now: 'Rain is likely',
    usual: 'Rain is common around this date',
    ask: 'Make it work in the rain: swap the outdoor stops for indoor ones nearby.',
    button: 'Ask Cicerone for a rainy-day version',
  },
  heat: {
    now: 'It will be very hot',
    usual: 'It is usually very hot around this date',
    ask: 'Make it bearable in the heat: keep the middle of the day indoors or in the shade.',
    button: 'Ask Cicerone to plan around the heat',
  },
  cold: {
    now: 'It will be freezing',
    usual: 'It is usually freezing around this date',
    ask: 'Make it comfortable in the cold: fewer outdoor stops and short walks between them.',
    button: 'Ask Cicerone for a warmer plan',
  },
  wind: {
    now: 'Strong wind is expected',
    usual: 'It is often very windy around this date',
    ask: 'Make it work in strong wind: move exposed outdoor stops indoors.',
    button: 'Ask Cicerone for a sheltered version',
  },
};

export const concernText = (concern: Concern, kind: DailyWeather['kind']): string =>
  kind === 'climate' ? CONCERNS[concern].usual : CONCERNS[concern].now;

/** The same rule the server uses when it adds weather cautions. */
export const isOutdoor = (activity: Activity): boolean =>
  activity.tags?.some((tag) => tag.trim().toLowerCase() === 'outdoor') ?? activity.type === 'nature';

/** Stops of the day that the weather would be felt at. */
export const exposedStops = (day: DayPlan): Activity[] =>
  day.activities.filter((a) => isOutdoor(a) || a.warnings?.some((w) => w.code === 'weather'));

export const degrees = (celsius: number, units: DistanceUnits): string =>
  `${Math.round(units === 'imperial' ? (celsius * 9) / 5 + 32 : celsius)}°`;

export const rainChance = (weather: DailyWeather): number | null =>
  weather.precipProbability === undefined ? null : Math.round(weather.precipProbability);

/** One sentence with everything the compact chip shows, for those who cannot see it. */
export function describeWeather(weather: DailyWeather, units: DistanceUnits): string {
  const rain = rainChance(weather);
  return [
    `${KINDS[weather.kind].label} for ${formatDate(weather.date)}: ${CONDITIONS[weather.condition].label}`,
    `high ${degrees(weather.tempMaxC, units)}`,
    `low ${degrees(weather.tempMinC, units)}`,
    // For past years' figures this is how often it rains, not what is coming.
    ...(rain === null
      ? []
      : [weather.kind === 'climate' ? `rain on about ${rain}% of such days` : `${rain}% chance of rain`]),
  ].join(', ');
}

export interface RoughDay {
  day: DayPlan;
  weather: DailyWeather;
  concern: Concern;
}

/** The days whose weather calls for a second look at the plan. */
export function roughDays(trip: Itinerary, weather: ReadonlyMap<number, DailyWeather>): RoughDay[] {
  return trip.days.flatMap((day) => {
    const found = weather.get(day.dayNumber);
    const concern = found ? concernOf(found) : null;
    return found && concern ? [{ day, weather: found, concern }] : [];
  });
}
