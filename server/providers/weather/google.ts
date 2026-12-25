/** Google Weather API. Not implemented yet. */
import type { WeatherProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { unavailable } from '../unavailable.ts';

export function createGoogleWeather(_ctx: ProviderContext): WeatherProvider {
  return {
    id: 'google',
    getDaily: () => unavailable('weather'),
    attribution: () => 'Weather data by Google',
  };
}
