import { describe, expect, it, vi } from 'vitest';
import { WeatherResponseSchema } from '../../shared/api.ts';
import { createApp } from '../app.ts';
import { createTestDeps } from '../testing.ts';
import type { WeatherProvider } from '../types.ts';

function setup() {
  const getDaily = vi.fn<WeatherProvider['getDaily']>(() => Promise.resolve([]));
  const weather: WeatherProvider = { id: 'open-meteo', getDaily, attribution: () => 'credit' };
  return { getDaily, app: createApp(createTestDeps({ weather })) };
}

const url = '/api/weather?lat=41.89&lng=12.49&start=2027-03-01&end=2027-03-03';

describe('GET /weather', () => {
  it('lets nothing keep a Google forecast', async () => {
    const weather: WeatherProvider = {
      id: 'google',
      getDaily: () => Promise.resolve([]),
      attribution: () => '',
    };
    const res = await createApp(createTestDeps({ weather })).request(url);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('passes the query on and lets only the browser keep the answer, briefly', async () => {
    const { app, getDaily } = setup();
    const res = await app.request(`${url}&hourly=true`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, max-age=600');
    expect(getDaily).toHaveBeenCalledWith(
      expect.objectContaining({
        location: { lat: 41.89, lng: 12.49 },
        start: '2027-03-01',
        end: '2027-03-03',
        hourly: true,
      }),
    );
    expect(WeatherResponseSchema.parse(await res.json())).toEqual({
      days: [],
      provider: 'open-meteo',
      attribution: 'credit',
    });
  });

  it.each(['end=2027-02-28', 'end=2027-04-01', 'end=2027-02-30', 'lat=91', 'hourly=yes'])(
    'refuses %s without asking the provider',
    async (override) => {
      const { app, getDaily } = setup();
      const params = new URLSearchParams(url.split('?')[1]);
      const [key = '', value = ''] = override.split('=');
      params.set(key, value);
      const res = await app.request(`/api/weather?${params.toString()}`);
      expect(res.status).toBe(400);
      expect(getDaily).not.toHaveBeenCalled();
    },
  );
});
