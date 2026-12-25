/** The destination endpoints in demo mode, against the response contract. */
import { describe, expect, it } from 'vitest';
import { API_PATHS, BriefResponseSchema, InspireResponseSchema } from '../../shared/api.ts';
import { createApp } from '../app.ts';
import { createTestDeps, postJson } from '../testing.ts';

const app = createApp(createTestDeps());

const trip = { startDate: '2027-04-28', endDate: '2027-05-05', homeCurrency: 'EUR' };

async function brief(body: object, on = app) {
  const res = await on.request(API_PATHS.destinationBrief, postJson(body));
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe('no-store');
  return BriefResponseSchema.parse(await res.json());
}

describe('POST /api/destination/brief in demo mode', () => {
  it.each([
    ['Rome', 'IT', 'Europe/Rome', 'Buongiorno', 'Monti'],
    ['Lisbon', 'PT', 'Europe/Lisbon', 'Bom dia', 'Alfama'],
    ['Tokyo', 'JP', 'Asia/Tokyo', 'Konnichiwa', 'Asakusa'],
  ])('briefs %s', async (destination, countryCode, timeZone, hello, area) => {
    const { brief: result, live } = await brief({ destination, ...trip });
    expect(result).toMatchObject({ destination, countryCode, timeZone });
    expect(result.summary).toContain(destination);
    expect(result.phrases?.[0]?.phrase).toBe(hello);
    expect(result.bestAreas?.map((a) => a.name).join()).toContain(area);
    expect(result.packing?.length).toBeGreaterThan(2);
    expect(result.events?.every((e) => e.date && e.date >= trip.startDate && e.date <= trip.endDate)).toBe(
      true,
    );
    expect(live?.text).toContain(destination);
    expect(live?.grounding.sources.length).toBeGreaterThan(0);
  });

  it('is the same every time', async () => {
    const first = await brief({ destination: 'Lisbon', ...trip }, createApp(createTestDeps()));
    expect(await brief({ destination: 'Lisbon', ...trip }, createApp(createTestDeps()))).toEqual(first);
  });

  it('answers for a place demo mode does not know', async () => {
    const { brief: result } = await brief({ destination: 'Xyzzy Springs' });
    expect(result.summary).toContain('Xyzzy Springs');
    expect(result.countryCode).toBeUndefined();
    expect(result.currency).toBeUndefined();
    expect(result.holidays).toBeUndefined();
    expect(result.entryNote).toContain('official government sources');
  });

  it('answers without a model with the facts alone', async () => {
    const { brief: result, live } = await brief(
      { destination: 'Rome', ...trip },
      createApp(createTestDeps({ llm: null })),
    );
    expect(result).toMatchObject({ countryName: 'Italy', emergencyNumber: '112' });
    expect(result.tipping).toBeUndefined();
    expect(live).toBeUndefined();
  });

  it('refuses dates that do not exist', async () => {
    const res = await app.request(
      API_PATHS.destinationBrief,
      postJson({ destination: 'Rome', startDate: '2027-13-01' }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'bad_request' } });
  });
});

describe('POST /api/inspire in demo mode', () => {
  it('suggests places with coordinates, pictures and typical weather', async () => {
    const res = await app.request(
      API_PATHS.inspire,
      postJson({ when: '2027-06', interests: ['history'], exclude: ['Rome', 'Tokyo, Japan'] }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { ideas } = InspireResponseSchema.parse(await res.json());
    expect(ideas).toHaveLength(6);
    for (const idea of ideas) {
      expect(['Rome', 'Tokyo']).not.toContain(idea.destination);
      expect(idea.location).toBeDefined();
      expect(idea.imageUrl).toBeDefined();
      expect(idea.weatherNote).toMatch(/^Typical for June: /);
    }
  });
});
