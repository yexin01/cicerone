/** Demo weather: seasonal values that follow from latitude and date. */
import type { DailyWeather, LatLng, WeatherCondition } from '../../../shared/schemas.ts';
import { addDays, daysBetween } from '../../lib/dates.ts';
import { hashString } from '../../lib/hash.ts';
import type { WeatherProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';

const FORECAST_DAYS = 10;

const clock = (hours: number) => {
  const minutes = Math.min(1439, Math.max(0, Math.round(hours * 60)));
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
};

function demoDay(location: LatLng, date: string, today: string, hourly: boolean): DailyWeather {
  const latitude = Math.abs(location.lat);
  const dayOfYear = daysBetween(`${date.slice(0, 4)}-01-01`, date);
  // +1 at the height of summer, -1 in mid winter
  const season = Math.cos((2 * Math.PI * (dayOfYear - 200)) / 365) * (location.lat < 0 ? -1 : 1);
  const hash = hashString(`${date}:${location.lat.toFixed(1)}:${location.lng.toFixed(1)}`);
  const tempMaxC = Math.round(32 - latitude * 0.3 + latitude * 0.22 * season + ((hash % 50) / 10 - 2.5));
  const tempMinC = tempMaxC - 7 - ((hash >>> 8) % 4);
  const precipProbability = (hash >>> 4) % 70;
  let condition: WeatherCondition = 'clear';
  if (precipProbability >= 60) condition = tempMaxC <= 1 ? 'snow' : 'rain';
  else if (precipProbability >= 40) condition = 'cloudy';
  else if (precipProbability >= 20) condition = 'partly_cloudy';
  const daylight = 12 + (latitude / 90) * 8 * season;
  const ahead = daysBetween(today, date);

  return {
    date,
    kind: ahead >= 0 && ahead <= FORECAST_DAYS ? 'forecast' : 'climate',
    condition,
    tempMaxC,
    tempMinC,
    precipProbability,
    precipMm: precipProbability >= 60 ? 2 + (hash % 8) : 0,
    windKph: 5 + (hash % 20),
    uvIndex: Math.min(11, Math.max(0, Math.round(6 + 4 * season - latitude / 20))),
    sunrise: clock(12.5 - daylight / 2),
    sunset: clock(12.5 + daylight / 2),
    summary: `${condition.replace('_', ' ')}, ${tempMaxC}°C (demo data)`,
    ...(hourly
      ? {
          hourly: Array.from({ length: 24 }, (_, hour) => ({
            time: clock(hour),
            condition,
            // warmest at 15:00, coldest at 03:00
            tempC: Math.round(
              (tempMaxC + tempMinC) / 2 +
                ((tempMaxC - tempMinC) / 2) * Math.cos((2 * Math.PI * (hour - 15)) / 24),
            ),
            precipProbability,
          })),
        }
      : {}),
  };
}

export function createMockWeather(ctx?: ProviderContext): WeatherProvider {
  return {
    id: 'mock',
    getDaily({ location, start, end, hourly = false }) {
      const today = (ctx?.now() ?? new Date()).toISOString().slice(0, 10);
      const count = Math.max(0, daysBetween(start, end) + 1);
      return Promise.resolve(
        Array.from({ length: count }, (_, i) => demoDay(location, addDays(start, i), today, hourly)),
      );
    },
    attribution: () => 'Demo weather data',
  };
}
