import type { DailyWeather } from '../../../shared/schemas.ts';
import { isGoogleMode } from '../../env.ts';
import { throwIfAborted } from '../../lib/errors.ts';
import type { WeatherProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { datesBetween } from './common.ts';
import { createGoogleWeather } from './google.ts';
import { createMockWeather } from './mock.ts';
import { createOpenMeteoWeather } from './openMeteo.ts';

/** Asks `fallback` for whatever dates `primary` could not give. */
function withFallback(
  primary: WeatherProvider,
  fallback: WeatherProvider,
  ctx: ProviderContext,
): WeatherProvider {
  return {
    id: primary.id,
    async getDaily(q) {
      const days = new Map<string, DailyWeather>();
      try {
        for (const day of await primary.getDaily(q)) days.set(day.date, day);
      } catch (err) {
        throwIfAborted(q.signal);
        ctx.logger.warn('weather provider failed', { provider: primary.id, error: err });
      }
      const dates = datesBetween(q.start, q.end);
      const missing = dates.filter((date) => !days.has(date));
      const [first] = missing;
      if (first) {
        try {
          const range = { ...q, start: first, end: missing.at(-1) ?? first };
          for (const day of await fallback.getDaily(range)) {
            if (!days.has(day.date)) days.set(day.date, day);
          }
        } catch (err) {
          throwIfAborted(q.signal);
          if (days.size === 0) throw err;
        }
      }
      return dates.flatMap((date) => days.get(date) ?? []);
    },
    // either source may have answered, so both are credited
    attribution: () => [primary.attribution(), fallback.attribution()].filter(Boolean).join(' · '),
  };
}

export function createWeatherProvider(ctx: ProviderContext): WeatherProvider {
  if (ctx.env.mock) return createMockWeather(ctx);
  const openMeteo = createOpenMeteoWeather(ctx);
  return isGoogleMode(ctx.env) ? withFallback(createGoogleWeather(ctx), openMeteo, ctx) : openMeteo;
}
