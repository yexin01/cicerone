import { describe, expect, it, vi } from 'vitest';
import { DailyWeatherSchema, type DailyWeather } from '../../../shared/schemas.ts';
import { status, stubFetch, testContext, type Call } from '../routing/__fixtures__/context.ts';
import daysFixture from './__fixtures__/google-days.json' with { type: 'json' };
import hoursFixture from './__fixtures__/google-hours.json' with { type: 'json' };
import { createGoogleWeather, googleCondition } from './google.ts';

const rome = { lat: 41.8902, lng: 12.4922 };
const range = (start: string, end: string, hourly = false) => ({ location: rome, start, end, hourly });
const isHours = (call: Call) => call.url.pathname.endsWith('hours:lookup');
const service = (call: Call) =>
  isHours(call) ? hoursFixture[call.url.searchParams.has('pageToken') ? 1 : 0] : daysFixture;

const typical = (date: string): DailyWeather => ({
  date,
  kind: 'climate',
  condition: 'clear',
  tempMaxC: 20,
  tempMinC: 10,
});

function setup() {
  const climate = vi.fn((_where: object, dates: readonly string[]) => Promise.resolve(dates.map(typical)));
  return { climate, weather: createGoogleWeather(testContext(), climate) };
}

describe('Google Weather', () => {
  it('asks for ten metric days and maps them', async () => {
    const calls = stubFetch(service);
    const days = await setup().weather.getDaily(range('2027-03-01', '2027-03-02'));

    expect(calls).toHaveLength(1);
    expect(`${calls[0]?.url.origin}${calls[0]?.url.pathname}`).toBe(
      'https://weather.googleapis.com/v1/forecast/days:lookup',
    );
    expect(Object.fromEntries(calls[0]?.url.searchParams ?? [])).toEqual({
      'location.latitude': '41.89',
      'location.longitude': '12.49',
      unitsSystem: 'METRIC',
      languageCode: 'en',
      days: '10',
      pageSize: '10',
    });
    expect(calls[0]?.headers.get('x-goog-api-key')).toBe('server-key');
    expect(calls[0]?.url.search).not.toContain('server-key');
    expect(days).toEqual([
      {
        date: '2027-03-01',
        kind: 'forecast',
        condition: 'clear',
        tempMaxC: 16.3,
        tempMinC: 7.8,
        precipProbability: 40,
        precipMm: 1.8,
        windKph: 21,
        uvIndex: 4,
        sunrise: '06:44',
        sunset: '18:02',
        summary: 'Cool and sunny, 16° / 8°',
      },
      // zero values are left out of the response
      {
        date: '2027-03-02',
        kind: 'forecast',
        condition: 'cloudy',
        tempMaxC: 0,
        tempMinC: -3,
        precipProbability: 0,
        precipMm: 0,
        windKph: 8,
        summary: 'Cold and cloudy, 0° / -3°',
      },
    ]);
    for (const day of days) DailyWeatherSchema.parse(day);
  });

  it('reads imperial units and the single day part used in Japan and Korea', async () => {
    stubFetch(() => ({
      timeZone: { id: 'Asia/Tokyo' },
      forecastDays: [
        {
          displayDate: { year: 2027, month: 3, day: 2 },
          fullDayForecast: {
            weatherCondition: { type: 'SNOW_SHOWERS' },
            precipitation: { probability: { percent: 60 }, qpf: { quantity: 0.5, unit: 'INCHES' } },
            wind: { speed: { value: 10, unit: 'MILES_PER_HOUR' } },
            uvIndex: 2,
          },
          maxTemperature: { degrees: 41, unit: 'FAHRENHEIT' },
          minTemperature: { degrees: 32, unit: 'FAHRENHEIT' },
        },
      ],
    }));
    const [day] = await setup().weather.getDaily(range('2027-03-02', '2027-03-02'));
    expect(day).toMatchObject({
      condition: 'snow',
      tempMaxC: 5,
      tempMinC: 0,
      precipProbability: 60,
      precipMm: 12.7,
      windKph: 16.1,
      uvIndex: 2,
    });
  });

  it('fetches hours page by page, only up to the last date wanted', async () => {
    const calls = stubFetch(service);
    const days = await setup().weather.getDaily(range('2027-03-01', '2027-03-02', true));
    const hourCalls = calls.filter(isHours);
    expect(hourCalls.map((c) => c.url.searchParams.get('pageToken'))).toEqual([null, 'page-2']);
    expect(Object.fromEntries(hourCalls[0]?.url.searchParams ?? [])).toMatchObject({
      hours: '48',
      pageSize: '24',
    });
    expect(days[0]?.hourly).toEqual([
      { time: '10:00', condition: 'clear', tempC: 14, precipProbability: 5 },
      { time: '11:00', condition: 'partly_cloudy', tempC: 15, precipProbability: 10 },
    ]);
    // midnight arrives without an hour
    expect(days[1]?.hourly).toEqual([{ time: '00:00', condition: 'rain', tempC: 9, precipProbability: 70 }]);
  });

  it('keeps the days when the hours fail', async () => {
    stubFetch((call) => (isHours(call) ? status(503) : daysFixture));
    const days = await setup().weather.getDaily(range('2027-03-01', '2027-03-02', true));
    expect(days).toHaveLength(2);
    expect(days[0]).not.toHaveProperty('hourly');
  });

  it('gives typical weather beyond the ten days', async () => {
    stubFetch(service);
    const { climate, weather } = setup();
    const days = await weather.getDaily(range('2027-03-01', '2027-03-13'));
    expect(climate).toHaveBeenCalledWith(
      { location: rome },
      ['2027-03-11', '2027-03-12', '2027-03-13'],
      undefined,
    );
    // the dates Google did not send stay open for the fallback
    expect(days.map((d) => d.date)).toEqual([
      '2027-03-01',
      '2027-03-02',
      '2027-03-11',
      '2027-03-12',
      '2027-03-13',
    ]);
  });

  it('does not ask Google about a far-off trip', async () => {
    const calls = stubFetch(service);
    const days = await setup().weather.getDaily(range('2027-07-01', '2027-07-03'));
    expect(calls).toHaveLength(0);
    expect(days.map((d) => d.kind)).toEqual(['climate', 'climate', 'climate']);
  });

  it('holds the answer for an hour', async () => {
    const calls = stubFetch(service);
    const { weather } = setup();
    await weather.getDaily(range('2027-03-01', '2027-03-02'));
    await weather.getDaily(range('2027-03-02', '2027-03-02'));
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['an unsupported country', () => status(404)],
    ['an unreadable answer', () => ({ forecastDays: 'none' })],
  ])('fails for %s, so that the fallback takes over', async (_name, answer) => {
    stubFetch(answer);
    await expect(setup().weather.getDaily(range('2027-03-01', '2027-03-02'))).rejects.toMatchObject({
      code: 'upstream_error',
    });
  });

  it.each([
    ['CLEAR', 'clear'],
    ['MOSTLY_CLEAR', 'clear'],
    ['PARTLY_CLOUDY', 'partly_cloudy'],
    ['MOSTLY_CLOUDY', 'cloudy'],
    ['WINDY', 'windy'],
    ['FOG', 'fog'],
    ['LIGHT_RAIN_SHOWERS', 'rain'],
    ['WIND_AND_RAIN', 'rain'],
    ['MODERATE_TO_HEAVY_RAIN', 'heavy_rain'],
    ['RAIN_AND_SNOW', 'snow'],
    ['SCATTERED_THUNDERSTORMS', 'thunderstorm'],
    ['CLEAR_AFTER_FOG_IN_THE_MORNING', 'clear'],
    ['CLEAR_WITH_PERIODIC_RAIN_LATER', 'rain'],
    ['CLOUDY_PERIODICALLY_CLEAR', 'partly_cloudy'],
    ['VERY_HOT', 'clear'],
    ['TYPE_UNSPECIFIED', 'unknown'],
  ])('reads %s as %s', (type, condition) => {
    expect(googleCondition(type)).toBe(condition);
  });
});
