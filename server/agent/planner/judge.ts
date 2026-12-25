/**
 * The final word on a plan: the engine validator, plus the warnings it does not compute (rain,
 * booking ahead, places that could not be confirmed) and maps links.
 */
import { mergeWarnings, validateItinerary } from '../../../shared/engine/index.ts';
import type {
  ActivityWarning,
  DailyWeather,
  Itinerary,
  OpeningHours,
  TravelPreferences,
} from '../../../shared/schemas.ts';
import { windowPreferences, type DayWindow } from './context.ts';
import { isOutdoor, unverifiedWarning, withMapsLinks } from './stops.ts';

export type Unconfirmed = 'not_found' | 'failed' | 'ambiguous';

export interface JudgeOptions {
  hours: Record<string, OpeningHours>;
  preferences: TravelPreferences;
  window: DayWindow;
  /** Stops whose place could not be confirmed, and why. */
  unconfirmed: ReadonlyMap<string, Unconfirmed>;
  weather?: ReadonlyMap<string, DailyWeather>;
  /** Only these days are judged anew; the others keep the warnings they came with. Default all. */
  days?: ReadonlySet<number>;
}

const WET = new Set(['rain', 'heavy_rain', 'snow', 'thunderstorm']);

export const isWet = (weather: DailyWeather | undefined) =>
  weather !== undefined && (WET.has(weather.condition) || (weather.precipProbability ?? 0) >= 60);

function weatherWarning(weather: DailyWeather): ActivityWarning {
  const snow = weather.condition === 'snow';
  const what = snow ? 'Snow' : 'Rain';
  return {
    code: 'weather',
    severity: 'info',
    message:
      weather.kind === 'climate'
        ? `${what} is common around this date: have an indoor alternative in mind.`
        : `${what} is likely: have an indoor alternative in mind.`,
  };
}

export function judge(
  itinerary: Itinerary,
  options: JudgeOptions,
): { itinerary: Itinerary; tripWarnings: ActivityWarning[] } {
  const { hours, unconfirmed, weather, days: scope } = options;
  const inScope = (dayNumber: number) => !scope || scope.has(dayNumber);
  const result = validateItinerary(itinerary, {
    hoursByPlaceId: hours,
    preferences: { ...options.preferences, ...windowPreferences(options.window) },
  });
  const merged = mergeWarnings(itinerary, result);

  const days = merged.days.map((day, index) => {
    if (!inScope(day.dayNumber)) return itinerary.days[index] ?? day;
    const forecast = weather?.get(day.date);
    return {
      ...day,
      activities: day.activities.map((activity) => {
        const reason = unconfirmed.get(activity.id);
        // a forecast that was looked up replaces the rain warnings from before
        const warnings = (activity.warnings ?? []).filter(
          (w) => !(weather && w.code === 'weather') && !(reason && w.code === 'unverified_place'),
        );
        if (reason) warnings.push(unverifiedWarning(reason));
        if (forecast && isWet(forecast) && isOutdoor(activity)) warnings.push(weatherWarning(forecast));
        if (activity.bookingRequired && !warnings.some((w) => w.code === 'booking_recommended')) {
          warnings.push({
            code: 'booking_recommended',
            severity: 'info',
            message: 'Booking ahead is recommended.',
          });
        }
        const next = { ...activity };
        if (warnings.length > 0) next.warnings = warnings;
        else delete next.warnings;
        return next;
      }),
    };
  });

  return { itinerary: withMapsLinks({ ...merged, days }), tripWarnings: result.trip };
}
