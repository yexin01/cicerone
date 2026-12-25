/** Archive responses for any requested range, in the documented shape, with values that are easy to sum. */

const DAY = 86_400;
/** Europe/Rome in winter; the service applies one offset to the whole response. */
const OFFSET = 3_600;

/**
 * Warmer the further back the year (11° for 2026, 20° for 2017), rain (5 mm) on even days of the month,
 * sunrise at 05:00 UTC and sunset at 18:00 UTC.
 */
export function archiveResponse(url: URL) {
  const start = url.searchParams.get('start_date') ?? '';
  const end = url.searchParams.get('end_date') ?? '';
  const midnights: number[] = [];
  for (let t = Date.parse(`${start}T00:00:00Z`); t <= Date.parse(`${end}T00:00:00Z`); t += DAY * 1000) {
    midnights.push(t / 1000);
  }
  const dates = midnights.map((t) => new Date(t * 1000).toISOString().slice(0, 10));
  const max = dates.map((d) => 10 + 2027 - Number(d.slice(0, 4)));
  const wet = dates.map((d) => Number(d.slice(8)) % 2 === 0);
  return {
    latitude: 41.9,
    longitude: 12.5,
    utc_offset_seconds: OFFSET,
    timezone: 'Europe/Rome',
    daily: {
      time: midnights.map((t) => t - OFFSET),
      weather_code: wet.map((w) => (w ? 63 : 1)),
      temperature_2m_max: max,
      temperature_2m_min: max.map((v) => v - 8),
      precipitation_sum: wet.map((w) => (w ? 5 : 0.4)),
      wind_speed_10m_max: max.map(() => 12.25),
      sunrise: midnights.map((t) => t + 5 * 3600),
      sunset: midnights.map((t) => t + 18 * 3600),
    },
  };
}
