import { describe, expect, it } from 'vitest';
import { status, stubFetch, testContext, type Call } from '../routing/__fixtures__/context.ts';
import { archiveResponse } from './__fixtures__/archive.ts';
import daysFixture from './__fixtures__/google-days.json' with { type: 'json' };
import { createWeatherProvider } from './index.ts';

const query = { location: { lat: 41.89, lng: 12.49 }, start: '2027-03-01', end: '2027-03-03' };

/** Open-Meteo forecast for 1 to 3 March, all at 11°. */
const openMeteo = (call: Call) =>
  call.url.pathname === '/v1/archive'
    ? archiveResponse(call.url)
    : {
        timezone: 'Europe/Rome',
        utc_offset_seconds: 3600,
        daily: {
          time: ['2027-02-28T23:00:00Z', '2027-03-01T23:00:00Z', '2027-03-02T23:00:00Z'].map(
            (iso) => Date.parse(iso) / 1000,
          ),
          temperature_2m_max: [11, 11, 11],
          temperature_2m_min: [5, 5, 5],
        },
      };
const isGoogle = (call: Call) => call.url.hostname === 'weather.googleapis.com';

describe('createWeatherProvider', () => {
  const google = () => createWeatherProvider(testContext());

  it('prefers Google and asks Open-Meteo only for what it lacks', async () => {
    const calls = stubFetch((call) => (isGoogle(call) ? daysFixture : openMeteo(call)));
    const days = await google().getDaily(query);
    expect(days.map((d) => [d.date, d.tempMaxC])).toEqual([
      ['2027-03-01', 16.3],
      ['2027-03-02', 0],
      // the fixture has no third day
      ['2027-03-03', 11],
    ]);
    expect(calls).toHaveLength(2);
  });

  it('falls back to Open-Meteo entirely when Google fails', async () => {
    stubFetch((call) => (isGoogle(call) ? status(404) : openMeteo(call)));
    const days = await google().getDaily(query);
    expect(days.map((d) => d.tempMaxC)).toEqual([11, 11, 11]);
  });

  it('keeps what Google gave when the fallback fails', async () => {
    stubFetch((call) => (isGoogle(call) ? daysFixture : status(400)));
    await expect(google().getDaily(query)).resolves.toHaveLength(2);
  });

  it('fails when neither has anything', async () => {
    stubFetch(() => status(400));
    await expect(google().getDaily(query)).rejects.toMatchObject({ code: 'upstream_error' });
  });

  it('credits both in Google mode', () => {
    expect(google().id).toBe('google');
    expect(google().attribution()).toBe('Weather data by Google · Weather data by Open-Meteo.com');
  });

  it('uses Open-Meteo alone without Google keys', async () => {
    const calls = stubFetch(openMeteo);
    const provider = createWeatherProvider(
      testContext({ googleMapsServerKey: undefined, googleMapsBrowserKey: undefined }),
    );
    await provider.getDaily(query);
    expect(provider.id).toBe('open-meteo');
    expect(calls.some(isGoogle)).toBe(false);
  });

  it('stays offline in demo mode', () => {
    expect(createWeatherProvider(testContext({ mock: true })).id).toBe('mock');
  });
});
