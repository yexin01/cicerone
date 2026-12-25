import { isGoogleMode } from '../../env.ts';
import { throwIfAborted } from '../../lib/errors.ts';
import type { WeatherProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { createGoogleWeather } from './google.ts';
import { createMockWeather } from './mock.ts';
import { createOpenMeteoWeather } from './openMeteo.ts';

function withFallback(primary: WeatherProvider, fallback: WeatherProvider): WeatherProvider {
  return {
    id: primary.id,
    async getDaily(q) {
      try {
        const days = await primary.getDaily(q);
        if (days.length > 0) return days;
      } catch {
        throwIfAborted(q.signal);
      }
      return fallback.getDaily(q);
    },
    // either source may have answered, so both are credited
    attribution: () => [primary.attribution(), fallback.attribution()].filter(Boolean).join(' · '),
  };
}

export function createWeatherProvider(ctx: ProviderContext): WeatherProvider {
  if (ctx.env.mock) return createMockWeather(ctx);
  const openMeteo = createOpenMeteoWeather(ctx);
  return isGoogleMode(ctx.env) ? withFallback(createGoogleWeather(ctx), openMeteo) : openMeteo;
}
