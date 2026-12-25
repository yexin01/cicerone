/** Open-Meteo forecast and climate data (`OPEN_METEO_API_KEY` for commercial use). Not implemented yet. */
import type { WeatherProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { unavailable } from '../unavailable.ts';

export function createOpenMeteoWeather(_ctx: ProviderContext): WeatherProvider {
  return {
    id: 'open-meteo',
    getDaily: () => unavailable('weather'),
    attribution: () => 'Weather data by Open-Meteo.com',
  };
}
