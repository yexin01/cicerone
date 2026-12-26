import { describe, expect, it, vi } from 'vitest';
import { DailyWeatherSchema } from '../../../shared/schemas.ts';
import { TEST_NOW } from '../../testing.ts';
import { status, stubFetch, testContext, type Call } from '../routing/__fixtures__/context.ts';
import { archiveResponse } from './__fixtures__/archive.ts';
import forecastFixture from './__fixtures__/open-meteo-forecast.json' with { type: 'json' };
import { createOpenMeteoWeather, wmoCondition } from './openMeteo.ts';

const rome = { lat: 41.8902, lng: 12.4922 };
const isArchive = (call: Call) => call.url.pathname === '/v1/archive';
/** Like the real service, sends hours only when they are asked for. */
const service = (call: Call) => {
  if (isArchive(call)) return archiveResponse(call.url);
  const { hourly, ...daily } = forecastFixture;
  return call.url.searchParams.has('hourly') ? { ...daily, hourly } : daily;
};
const range = (start: string, end: string, hourly = false) => ({ location: rome, start, end, hourly });
const epoch = (iso: string) => Date.parse(iso) / 1000;

const weather = (env = {}, now?: string) => createOpenMeteoWeather(testContext(env, now));

describe('the forecast', () => {
  it('asks for the documented fields and maps them, with local sunrise and sunset', async () => {
    const calls = stubFetch(service);
    const days = await weather().getDaily(range('2027-02-28', '2027-03-02'));

    expect(calls).toHaveLength(1);
    expect(`${calls[0]?.url.origin}${calls[0]?.url.pathname}`).toBe('https://api.open-meteo.com/v1/forecast');
    expect(Object.fromEntries(calls[0]?.url.searchParams ?? [])).toEqual({
      latitude: '41.89',
      longitude: '12.49',
      timezone: 'auto',
      timeformat: 'unixtime',
      forecast_days: '16',
      past_days: '7',
      daily:
        'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,' +
        'uv_index_max,sunrise,sunset,wind_speed_10m_max',
    });
    expect(days).toEqual([
      {
        date: '2027-02-28',
        kind: 'observed',
        condition: 'rain',
        tempMaxC: 13.4,
        tempMinC: 7.1,
        precipProbability: 90,
        precipMm: 6.4,
        windKph: 18.3,
        uvIndex: 2.5,
        sunrise: '06:45',
        sunset: '18:01',
        summary: 'Cool and rainy, 13° / 7°',
      },
      expect.objectContaining({
        date: '2027-03-01',
        kind: 'forecast',
        condition: 'clear',
        summary: 'Cool and sunny, 16° / 8°',
      }),
      {
        date: '2027-03-02',
        kind: 'forecast',
        condition: 'unknown',
        tempMaxC: 17,
        tempMinC: 9.6,
        precipMm: 0.2,
        windKph: 12.5,
        sunrise: '06:42',
        sunset: '18:03',
        summary: 'Mild, 17° / 10°',
      },
    ]);
    for (const day of days) DailyWeatherSchema.parse(day);
  });

  it('slices the hours into local days', async () => {
    const calls = stubFetch(service);
    const days = await weather().getDaily(range('2027-03-01', '2027-03-02', true));
    expect(calls[0]?.url.searchParams.get('hourly')).toBe(
      'temperature_2m,precipitation_probability,weather_code',
    );
    // 23:00 UTC on the 28th is already the 1st in Rome; the missing value is left out
    expect(days[0]?.hourly).toEqual([
      { time: '00:00', condition: 'cloudy', tempC: 8.2, precipProbability: 70 },
      { time: '01:00', condition: 'partly_cloudy', tempC: 8.4, precipProbability: 20 },
      { time: '14:00', condition: 'clear', tempC: 15.9, precipProbability: 5 },
    ]);
    expect(days[1]?.hourly).toEqual([{ time: '14:00', condition: 'fog', tempC: 16.5 }]);
  });

  it('applies the clock change of the zone itself', async () => {
    const dates = ['2027-03-27', '2027-03-28'];
    stubFetch(() => ({
      timezone: 'Europe/Rome',
      utc_offset_seconds: 3600,
      daily: {
        time: dates.map((d) => epoch(`${d}T00:00:00Z`) - 3600),
        temperature_2m_max: [18, 19],
        temperature_2m_min: [8, 9],
        sunrise: [epoch('2027-03-27T04:56:00Z'), epoch('2027-03-28T04:54:00Z')],
        sunset: [epoch('2027-03-27T17:28:00Z'), epoch('2027-03-28T17:29:00Z')],
      },
    }));
    const days = await weather({}, '2027-03-26T09:00:00Z').getDaily(range('2027-03-27', '2027-03-28'));
    expect(days.map((d) => [d.date, d.sunrise, d.sunset])).toEqual([
      ['2027-03-27', '05:56', '18:28'],
      ['2027-03-28', '06:54', '19:29'],
    ]);
  });

  it('keeps dates right far from Greenwich', async () => {
    stubFetch(() => ({
      timezone: 'Pacific/Auckland',
      utc_offset_seconds: 46_800,
      daily: {
        time: [epoch('2027-03-02T00:00:00Z') - 46_800],
        temperature_2m_max: [22],
        temperature_2m_min: [15],
      },
    }));
    const [day] = await weather().getDaily(range('2027-03-02', '2027-03-02'));
    expect(day).toMatchObject({ date: '2027-03-02', tempMaxC: 22 });
  });

  it('has no sunrise at 00:00 where the sun does not rise or set', async () => {
    const midnight = epoch('2027-03-02T00:00:00Z') - 3600;
    const day = 86_400;
    stubFetch(() => ({
      timezone: 'Arctic/Longyearbyen',
      utc_offset_seconds: 3600,
      daily: {
        time: [midnight, midnight + day, midnight + 2 * day],
        temperature_2m_max: [-8, -8, -8],
        temperature_2m_min: [-15, -15, -15],
        // what the service sends for a polar night and for the midnight sun, then an ordinary day
        sunrise: [midnight, midnight + day, midnight + 2 * day + 8 * 3600],
        sunset: [midnight, midnight + 2 * day, midnight + 2 * day + 16 * 3600],
      },
    }));
    const days = await weather().getDaily(range('2027-03-02', '2027-03-04'));
    expect(days.map((d) => [d.sunrise, d.sunset])).toEqual([
      [undefined, undefined],
      [undefined, undefined],
      ['08:00', '16:00'],
    ]);
  });

  it('lists the hour that happens twice once', async () => {
    stubFetch(() => ({
      timezone: 'Pacific/Auckland',
      utc_offset_seconds: 46_800,
      daily: {
        time: [epoch('2027-04-04T00:00:00Z') - 46_800],
        temperature_2m_max: [22],
        temperature_2m_min: [11],
      },
      // on 4 April 2027 the clocks go back and 02:00 comes round twice
      hourly: {
        time: ['2027-04-03T13:00:00Z', '2027-04-03T14:00:00Z', '2027-04-03T15:00:00Z'].map(epoch),
        temperature_2m: [12, 11.5, 11],
      },
    }));
    const [day] = await weather({}, '2027-04-02T00:00:00Z').getDaily(range('2027-04-04', '2027-04-04', true));
    expect(day?.hourly?.map((h) => [h.time, h.tempC])).toEqual([
      ['02:00', 12],
      ['03:00', 11],
    ]);
  });

  it('is cached for an hour, separately with and without hours', async () => {
    const calls = stubFetch(service);
    const provider = weather();
    await provider.getDaily(range('2027-03-01', '2027-03-02'));
    await provider.getDaily(range('2027-03-02', '2027-03-02'));
    expect(calls).toHaveLength(1);
    await provider.getDaily(range('2027-03-01', '2027-03-02', true));
    expect(calls).toHaveLength(2);
  });

  it('uses the commercial hosts with a key', async () => {
    const calls = stubFetch(service);
    await weather({ openMeteoApiKey: 'om-key' }).getDaily(range('2027-03-01', '2027-03-20'));
    expect(new Set(calls.map((c) => c.url.hostname))).toEqual(
      new Set(['customer-api.open-meteo.com', 'customer-archive-api.open-meteo.com']),
    );
    expect(calls.every((c) => c.url.searchParams.get('apikey') === 'om-key')).toBe(true);
  });
});

describe('typical weather beyond the forecast', () => {
  it('pools the same days of ten past years, one request each', async () => {
    const calls = stubFetch(service);
    const [day] = await weather().getDaily(range('2027-06-15', '2027-06-15'));

    expect(calls).toHaveLength(10);
    expect(calls.every(isArchive)).toBe(true);
    expect(calls[0]?.url.hostname).toBe('archive-api.open-meteo.com');
    expect(calls.map((c) => c.url.searchParams.get('start_date')).sort()).toEqual(
      Array.from({ length: 10 }, (_, i) => `${2017 + i}-06-12`),
    );
    expect(Object.fromEntries(calls[0]?.url.searchParams ?? [])).toMatchObject({
      end_date: '2026-06-18',
      daily:
        'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max,sunrise,sunset',
      timezone: 'auto',
    });
    expect(day).toEqual({
      date: '2027-06-15',
      kind: 'climate',
      // 4 of the 7 pooled days are wet in each year
      condition: 'rain',
      precipProbability: 57,
      precipMm: 5,
      tempMaxC: 15.5,
      tempMinC: 7.5,
      windKph: 12.3,
      // the instants of the year before, read in the zone for the requested date
      sunrise: '07:00',
      sunset: '20:00',
      summary: 'Usually cool and rainy, 16° / 8°',
    });
    DailyWeatherSchema.parse(day);
  });

  it('takes the dry days’ weather when most days are dry', async () => {
    stubFetch(service);
    const [day] = await weather().getDaily(range('2027-06-16', '2027-06-16'));
    // the rain of a dry day, not of the wet ones that there are as well
    expect(day).toMatchObject({ condition: 'clear', precipProbability: 43, precipMm: 0.4 });
  });

  it('asks once per year for a whole range and keeps the answers for a month', async () => {
    const calls = stubFetch(service);
    const provider = weather();
    const days = await provider.getDaily(range('2027-12-28', '2028-01-03'));
    expect(days.map((d) => d.kind)).toEqual(Array.from({ length: 7 }, () => 'climate'));
    expect(calls).toHaveLength(10);
    expect(calls.map((c) => c.url.searchParams.get('start_date'))).toContain('2025-12-25');
    await provider.getDaily(range('2027-12-28', '2028-01-03'));
    expect(calls).toHaveLength(10);
  });

  it('reaches further back for dates more than a year ahead, leap day included', async () => {
    const calls = stubFetch(service);
    const [day] = await weather().getDaily(range('2028-02-29', '2028-02-29'));
    expect(day?.date).toBe('2028-02-29');
    const ends = calls.map((c) => c.url.searchParams.get('end_date') ?? '').sort();
    expect(ends).toHaveLength(10);
    // 2027's window has not happened yet; 2024's is around its own 29 February
    expect(ends.at(-1)).toBe('2026-03-03');
    expect(ends.every((end) => end <= '2027-02-23')).toBe(true);
  });

  it('joins forecast and typical weather for a trip across the horizon', async () => {
    stubFetch((call) => {
      if (isArchive(call)) return archiveResponse(call.url);
      const dates = ['2027-03-15', '2027-03-16'];
      return {
        timezone: 'Europe/Rome',
        utc_offset_seconds: 3600,
        daily: {
          time: dates.map((d) => epoch(`${d}T00:00:00Z`) - 3600),
          temperature_2m_max: [15, null],
          temperature_2m_min: [6, null],
        },
      };
    });
    const days = await weather().getDaily(range('2027-03-15', '2027-03-18'));
    // the 16th is in the forecast without values
    expect(days.map((d) => [d.date, d.kind])).toEqual([
      ['2027-03-15', 'forecast'],
      ['2027-03-16', 'climate'],
      ['2027-03-17', 'climate'],
      ['2027-03-18', 'climate'],
    ]);
  });

  it('does without a year that fails, and needs at least three', async () => {
    stubFetch((call) =>
      call.url.searchParams.get('start_date')?.startsWith('2024') ? status(400) : service(call),
    );
    const [day] = await weather().getDaily(range('2027-06-15', '2027-06-15'));
    expect(day?.kind).toBe('climate');

    const calls = stubFetch(() => status(503));
    await expect(weather().getDaily(range('2027-06-15', '2027-06-15'))).rejects.toMatchObject({
      code: 'upstream_error',
    });
    // it stops asking early, with one retry per request
    expect(calls.length).toBeLessThanOrEqual(10);
  });
});

describe('the weather of an area', () => {
  // the middle of the island is a mountain; people stay on its coasts
  const bali = { south: -8.85, west: 114.43, north: -8.06, east: 115.71 };
  const area = { ...range('2027-03-10', '2027-03-20'), location: { lat: -8.23, lng: 115.19 }, area: bali };
  const isHeights = (call: Call) => call.url.pathname === '/v1/elevation';
  const numbers = (call: Call | undefined, name: string) =>
    (call?.url.searchParams.get(name) ?? '').split(',').map(Number);

  it('is that of its lower parts, where people stay', async () => {
    const calls = stubFetch((call) =>
      isHeights(call) ? { elevation: [0, 3, 540, 1180, 320, 12, 860, 1710, 95] } : service(call),
    );
    const provider = weather();
    expect(await provider.getDaily(area)).not.toHaveLength(0);
    await provider.getDaily(area);

    const [heights, ...others] = calls;
    expect(heights?.url.hostname).toBe('api.open-meteo.com');
    expect(calls.filter(isHeights)).toHaveLength(1);
    // three by three, inside its borders
    const [lat, lng] = [numbers(heights, 'latitude'), numbers(heights, 'longitude')];
    expect([lat.length, lng.length, new Set(lat).size, new Set(lng).size]).toEqual([9, 9, 3, 3]);
    expect(lat.every((v) => v > bali.south && v < bali.north)).toBe(true);
    expect(lng.every((v) => v > bali.west && v < bali.east)).toBe(true);
    // a forecast and ten years of typical weather, all for the third lowest height
    expect(others).toHaveLength(11);
    expect(new Set(others.map((c) => c.url.searchParams.get('elevation')))).toEqual(new Set(['12']));
    expect(new Set(others.map((c) => c.url.searchParams.get('latitude')))).toEqual(new Set(['-8.23']));
  });

  it('is that of its middle when its heights are not known', async () => {
    const calls = stubFetch((call) => (isHeights(call) ? status(503) : service(call)));
    expect(await weather().getDaily(area)).not.toHaveLength(0);
    expect(calls.filter(isHeights)).toHaveLength(1);
    expect(calls.some((c) => c.url.searchParams.has('elevation'))).toBe(false);
  });

  it('asks for heights on both sides of the date line', async () => {
    const calls = stubFetch((call) => (isHeights(call) ? { elevation: [0, 0, 5] } : service(call)));
    const fiji = { south: -20.7, west: 176.9, north: -12.4, east: -178.2 };
    await weather().getDaily({ ...area, location: { lat: -17.8, lng: 178 }, area: fiji });
    expect(new Set(numbers(calls.find(isHeights), 'longitude'))).toEqual(new Set([177.72, 179.35, -179.02]));
  });
});

describe('past dates', () => {
  it('come from the archive as observed', async () => {
    const calls = stubFetch(service);
    const days = await weather().getDaily(range('2027-01-10', '2027-01-11'));
    expect(calls).toHaveLength(1);
    expect(Object.fromEntries(calls[0]?.url.searchParams ?? [])).toMatchObject({
      start_date: '2027-01-10',
      end_date: '2027-01-11',
    });
    expect(days.map((d) => [d.date, d.kind])).toEqual([
      ['2027-01-10', 'observed'],
      ['2027-01-11', 'observed'],
    ]);
    expect(days[0]).not.toHaveProperty('precipProbability');
  });
});

describe('failures', () => {
  it('offers typical weather when only the forecast is down, and says that it is typical', async () => {
    stubFetch((call) => (isArchive(call) ? archiveResponse(call.url) : status(503)));
    const days = await weather().getDaily(range('2027-03-02', '2027-03-03'));
    expect(days.map((d) => d.kind)).toEqual(['climate', 'climate']);
  });

  it('fails only with nothing to show', async () => {
    stubFetch(() => status(500));
    await expect(weather().getDaily(range('2027-03-02', '2027-03-03'))).rejects.toMatchObject({
      code: 'upstream_error',
    });
    stubFetch(() => ({ nonsense: true }));
    await expect(weather().getDaily(range('2027-03-02', '2027-03-02'))).rejects.toMatchObject({
      code: 'upstream_error',
    });
  });

  it('does not put a question that just failed to the service again', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(TEST_NOW));
    const calls = stubFetch(() => {
      throw new TypeError('fetch failed');
    });
    const provider = weather();
    const ask = () => expect(provider.getDaily(range('2027-06-15', '2027-06-15'))).rejects.toThrow();
    await ask();
    const first = calls.length;
    expect(first).toBeLessThanOrEqual(10);
    // what a page does: the same question from several places, each retried twice
    for (let i = 0; i < 12; i++) await ask();
    expect(calls).toHaveLength(first);
    clock.mockReturnValue(Date.parse(TEST_NOW) + 31_000);
    await ask();
    expect(calls.length).toBeGreaterThan(first);
    clock.mockRestore();
  });

  it('leaves a service that is down alone for a while, whatever is asked', async () => {
    const calls = stubFetch(() => status(503));
    const provider = weather();
    for (let day = 10; day < 22; day++) {
      await expect(provider.getDaily(range(`2027-06-${day}`, `2027-06-${day}`))).rejects.toMatchObject({
        code: 'upstream_error',
      });
    }
    expect(calls.length).toBeLessThanOrEqual(10);
  });

  it('keeps asking when the service only refuses a question', async () => {
    const calls = stubFetch((call) =>
      call.url.searchParams.get('latitude') === '1.00' ? status(400) : service(call),
    );
    const provider = weather();
    for (let day = 10; day < 16; day++) {
      const bad = { ...range(`2027-06-${day}`, `2027-06-${day}`), location: { lat: 1, lng: 1 } };
      await expect(provider.getDaily(bad)).rejects.toThrow();
    }
    // nobody else is turned away because of one visitor's impossible questions
    expect(await provider.getDaily(range('2027-06-15', '2027-06-15'))).toHaveLength(1);
    expect(calls.length).toBeGreaterThan(10);
  });

  it('stops when the request is cancelled', async () => {
    const calls = stubFetch(service);
    await expect(
      weather().getDaily({ ...range('2027-03-02', '2027-03-03'), signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(calls).toHaveLength(0);
  });
});

describe('WMO codes', () => {
  it.each([
    [[0, 1], 'clear'],
    [[2], 'partly_cloudy'],
    [[3], 'cloudy'],
    [[45, 48], 'fog'],
    [[51, 53, 55, 56, 57], 'drizzle'],
    [[61, 63, 66, 80, 81], 'rain'],
    [[65, 67, 82], 'heavy_rain'],
    [[71, 73, 75, 77, 85, 86], 'snow'],
    [[95, 96, 99], 'thunderstorm'],
    [[4, 42, 100], 'unknown'],
  ])('maps %j to %s', (codes, condition) => {
    for (const code of codes) expect(wmoCondition(code)).toBe(condition);
    expect(wmoCondition(undefined)).toBe('unknown');
  });
});
