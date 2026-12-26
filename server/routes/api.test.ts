/** Every JSON route in demo mode, plus what the app adds around them. */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import {
  AlternativesResponseSchema,
  API_PATHS,
  AutocompleteResponseSchema,
  BriefResponseSchema,
  FxResponseSchema,
  ImportBookingResponseSchema,
  ImportResponseSchema,
  InspireResponseSchema,
  LearnResponseSchema,
  LegsResponseSchema,
  MatrixResponseSchema,
  ParseTripResponseSchema,
  PlaceDetailsResponseSchema,
  PlaceSearchResponseSchema,
  PublicConfigSchema,
  VerifyResponseSchema,
  WeatherResponseSchema,
} from '../../shared/api.ts';
import type { Itinerary } from '../../shared/schemas.ts';
import { createApp } from '../app.ts';
import { AppError } from '../lib/errors.ts';
import { createTestDeps, postJson } from '../testing.ts';
import { generated } from './fixtures.ts';

const app = createApp(createTestDeps());
let itinerary: Itinerary;

beforeAll(async () => {
  itinerary = await generated(app);
});

const firstActivity = () => itinerary.days[0]?.activities[0]?.id ?? '';
const point = { location: { lat: 41.89, lng: 12.49 } };
const other = { location: { lat: 41.9, lng: 12.48 } };
const third = { location: { lat: 41.91, lng: 12.47 } };

interface Case {
  name: string;
  path: string;
  body?: () => unknown;
  schema: z.ZodType;
  invalid: { path?: string; body?: unknown };
  llm: boolean;
}

const cases: Case[] = [
  {
    name: 'verify',
    path: API_PATHS.tripsVerify,
    body: () => ({ itinerary }),
    schema: VerifyResponseSchema,
    invalid: { body: { itinerary: {} } },
    llm: false,
  },
  {
    name: 'alternatives',
    path: API_PATHS.tripsAlternatives,
    body: () => ({ itinerary, activityId: firstActivity() }),
    schema: AlternativesResponseSchema,
    invalid: { body: { itinerary: {} } },
    llm: true,
  },
  {
    name: 'parse',
    path: API_PATHS.tripsParse,
    body: () => ({ text: '4 days in Tokyo in May for 2 people who love food' }),
    schema: ParseTripResponseSchema,
    invalid: { body: { text: '' } },
    llm: true,
  },
  {
    name: 'autocomplete',
    path: `${API_PATHS.placesAutocomplete}?q=Lis&kind=destination`,
    schema: AutocompleteResponseSchema,
    invalid: { path: API_PATHS.placesAutocomplete },
    llm: false,
  },
  {
    name: 'search',
    path: `${API_PATHS.placesSearch}?q=museum&lat=41.9&lng=12.5`,
    schema: PlaceSearchResponseSchema,
    invalid: { path: `${API_PATHS.placesSearch}?type=museum` },
    llm: false,
  },
  {
    name: 'details',
    path: `${API_PATHS.placesDetails}?id=mock-rome-pantheon&provider=mock`,
    schema: PlaceDetailsResponseSchema,
    invalid: { path: API_PATHS.placesDetails },
    llm: false,
  },
  {
    name: 'legs',
    path: API_PATHS.routesLegs,
    body: () => ({ legs: [{ id: 'a', origin: point, destination: other }] }),
    schema: LegsResponseSchema,
    invalid: { body: { legs: [] } },
    llm: false,
  },
  {
    name: 'matrix',
    path: API_PATHS.routesMatrix,
    body: () => ({ points: [point, other] }),
    schema: MatrixResponseSchema,
    invalid: { body: { points: [point] } },
    llm: false,
  },
  {
    name: 'weather',
    path: `${API_PATHS.weather}?lat=41.9&lng=12.5&start=2027-03-02&end=2027-03-04&hourly=true`,
    schema: WeatherResponseSchema,
    invalid: { path: `${API_PATHS.weather}?lat=41.9&lng=12.5&start=2027-03-04&end=2027-03-02` },
    llm: false,
  },
  {
    name: 'import url',
    path: API_PATHS.importUrl,
    body: () => ({ url: 'https://blog.example.com/lisbon' }),
    schema: ImportResponseSchema,
    invalid: { body: { url: 'not a url' } },
    llm: true,
  },
  {
    name: 'import text',
    path: API_PATHS.importText,
    body: () => ({ text: 'Colosseum, then Da Enzo al 29' }),
    schema: ImportResponseSchema,
    invalid: { body: {} },
    llm: true,
  },
  {
    name: 'import image',
    path: API_PATHS.importImage,
    body: () => ({ imageBase64: 'aGVsbG8=', mimeType: 'image/png' }),
    schema: ImportResponseSchema,
    invalid: { body: { imageBase64: 'aGVsbG8=', mimeType: 'text/html' } },
    llm: true,
  },
  {
    name: 'import booking',
    path: API_PATHS.importBooking,
    body: () => ({ text: 'Flight AZ 611 JFK -> FCO 2027-04-05 17:30 08:10' }),
    schema: ImportBookingResponseSchema,
    invalid: { body: { text: '' } },
    llm: true,
  },
  {
    name: 'brief',
    path: API_PATHS.destinationBrief,
    body: () => ({
      destination: 'Tokyo',
      startDate: '2027-04-28',
      endDate: '2027-05-05',
      homeCurrency: 'EUR',
    }),
    schema: BriefResponseSchema,
    invalid: { body: { destination: '' } },
    llm: false,
  },
  {
    name: 'inspire',
    path: API_PATHS.inspire,
    body: () => ({ interests: ['food'], exclude: ['Rome'] }),
    schema: InspireResponseSchema,
    invalid: { body: { durationDays: 0 } },
    llm: true,
  },
  {
    name: 'fx',
    path: `${API_PATHS.fx}?base=eur&quote=jpy`,
    schema: FxResponseSchema,
    invalid: { path: `${API_PATHS.fx}?base=EURO&quote=JPY` },
    llm: false,
  },
  {
    name: 'learn',
    path: API_PATHS.profileLearn,
    body: () => ({
      profile: {},
      signals: [
        { kind: 'like', at: '2027-03-01T09:00:00Z', activity: { title: 'Pantheon', type: 'culture' } },
      ],
    }),
    schema: LearnResponseSchema,
    invalid: { body: { profile: {}, signals: [] } },
    llm: true,
  },
];

describe.each(cases)('$name', ({ path, body, schema, invalid, llm }) => {
  const request = () => (body ? postJson(body()) : undefined);

  it('answers with the contract shape', async () => {
    const res = await app.request(path, request());
    const json: unknown = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(200);
    expect(schema.safeParse(json).error).toBeUndefined();
  });

  it('rejects an invalid request', async () => {
    const res = await app.request(
      invalid.path ?? path,
      invalid.body === undefined ? undefined : postJson(invalid.body),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'bad_request', retryable: false } });
  });

  it(llm ? 'needs a model' : 'works without a model', async () => {
    const res = await createApp(createTestDeps({ llm: null })).request(path, request());
    expect(res.status).toBe(llm ? 503 : 200);
    if (llm) expect(await res.json()).toMatchObject({ error: { code: 'llm_not_configured' } });
  });
});

describe('details and behaviour', () => {
  it('reports health and configuration', async () => {
    await expect((await app.request(API_PATHS.health)).json()).resolves.toEqual({
      ok: true,
      mode: 'mock',
      version: '2.0.0',
    });
    const res = await app.request(API_PATHS.config);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(PublicConfigSchema.parse(await res.json())).toMatchObject({ mode: 'mock', version: '2.0.0' });
  });

  it('answers the configuration without asking the model service anything', async () => {
    const deps = createTestDeps();
    const unanswered = vi.fn(() => new Promise<never>(() => {}));
    const slow = createApp({ ...deps, llm: { ...deps.llm!, describe: unanswered } });
    expect((await slow.request(API_PATHS.config)).status).toBe(200);
    expect(unanswered).not.toHaveBeenCalled();
  });

  it('marks place and route answers as not cacheable', async () => {
    for (const path of [`${API_PATHS.placesSearch}?q=Rome`, `${API_PATHS.placesDetails}?id=nope`]) {
      expect((await app.request(path)).headers.get('cache-control')).toBe('no-store');
    }
    const res = await app.request(API_PATHS.routesMatrix, postJson({ points: [point, other] }));
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('searches nearby with a type and a location only', async () => {
    const res = await app.request(`${API_PATHS.placesSearch}?type=cafe&lat=41.9&lng=12.48&q=`);
    const { places } = PlaceSearchResponseSchema.parse(await res.json());
    expect(places.length).toBeGreaterThan(0);
    expect((await app.request(`${API_PATHS.placesSearch}?q=x&lat=41.9`)).status).toBe(400);
    expect((await app.request(`${API_PATHS.placesSearch}?q=x&lat=91&lng=0`)).status).toBe(400);
  });

  it('does not serve details of another provider', async () => {
    const res = await app.request(`${API_PATHS.placesDetails}?id=mock-rome-pantheon&provider=google`);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: 'not_found' } });
  });

  it('redirects to a photo, only to safe targets', async () => {
    const res = await app.request(`${API_PATHS.placesPhoto}?ref=mock-1`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toMatch(/^\/demo\//);
    expect((await app.request(`${API_PATHS.placesPhoto}?ref=unknown`)).status).toBe(404);
    expect((await app.request(API_PATHS.placesPhoto)).status).toBe(400);

    const deps = createTestDeps();
    for (const target of ['//evil.example/x', 'http://plain.example/x', 'javascript:alert(1)', '/\\evil']) {
      const places = { ...deps.places, resolvePhoto: () => Promise.resolve(target) };
      const unsafe = createApp(createTestDeps({ places }));
      expect((await unsafe.request(`${API_PATHS.placesPhoto}?ref=a`)).status).toBe(404);
    }
  });

  it('routes chains in one go and unrelated legs one by one', async () => {
    const deps = createTestDeps();
    const departures: (string | undefined)[] = [];
    const routing = {
      ...deps.routing,
      computeLeg: (q: Parameters<typeof deps.routing.computeLeg>[0]) => {
        departures.push(q.departureTime);
        return deps.routing.computeLeg(q);
      },
    };
    const timed = createApp(createTestDeps({ routing }));
    const body = {
      legs: [
        { id: 'a', origin: point, destination: other, departureTime: '10:30' },
        { id: 'b', origin: third, destination: point, departureTime: '15:00' },
      ],
      date: '2027-04-05',
      timeZone: 'Europe/Rome',
      modes: ['walk'],
    };
    const res = await timed.request(API_PATHS.routesLegs, postJson(body));
    const { legs, attribution } = LegsResponseSchema.parse(await res.json());
    expect(legs.map((l) => [l.id, l.options.length])).toEqual([
      ['a', 1],
      ['b', 1],
    ]);
    expect(attribution).toBe('Demo travel times');
    // summer time in Rome is UTC+2
    expect(departures).toEqual(['2027-04-05T08:30:00.000Z', '2027-04-05T13:00:00.000Z']);

    departures.length = 0;
    await timed.request(
      API_PATHS.routesLegs,
      postJson({
        ...body,
        date: '2027-01-05',
        legs: [body.legs[0], { id: 'b', origin: other, destination: third, departureTime: '11:00' }],
      }),
    );
    // a chain shares the first departure time
    expect(departures).toEqual(['2027-01-05T09:30:00.000Z', '2027-01-05T09:30:00.000Z']);

    const bad = await timed.request(API_PATHS.routesLegs, postJson({ ...body, timeZone: 'Mars/Olympus' }));
    expect(bad.status).toBe(400);
  });

  it('limits weather ranges to 31 real days', async () => {
    const get = (start: string, end: string) =>
      app.request(`${API_PATHS.weather}?lat=1&lng=1&start=${start}&end=${end}`);
    expect((await get('2027-03-01', '2027-03-31')).status).toBe(200);
    expect((await get('2027-03-01', '2027-04-01')).status).toBe(400);
    expect((await get('2027-02-30', '2027-03-02')).status).toBe(400);
  });

  it('answers 404 for a currency pair without a rate', async () => {
    expect((await app.request(`${API_PATHS.fx}?base=EUR&quote=XXX`)).status).toBe(404);
  });
});

describe('around the routes', () => {
  it('sets security headers', async () => {
    const res = await app.request(API_PATHS.health);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('refuses bodies over 4 MB', async () => {
    const res = await app.request(API_PATHS.importText, postJson({ text: 'x'.repeat(4 * 1024 * 1024) }));
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: { code: 'too_large' } });
  });

  it('answers broken JSON and wrong content types with the error shape', async () => {
    for (const init of [
      postJson('{nope'),
      { method: 'POST', body: '{}', headers: { 'content-type': 'text/plain' } },
    ]) {
      const res = await app.request(API_PATHS.importText, init);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: 'bad_request' } });
    }
  });

  it('maps provider failures and hides unexpected ones', async () => {
    const deps = createTestDeps();
    const failing = (error: Error) =>
      createApp(createTestDeps({ places: { ...deps.places, searchText: () => Promise.reject(error) } }));
    const known = await failing(new AppError('provider_unavailable', 'Not yet.')).request(
      `${API_PATHS.placesSearch}?q=a`,
    );
    expect(known.status).toBe(503);
    expect(await known.json()).toEqual({
      error: { code: 'provider_unavailable', message: 'Not yet.', retryable: false },
    });
    const unknown = await failing(new Error('secret detail')).request(`${API_PATHS.placesSearch}?q=a`);
    expect(unknown.status).toBe(500);
    expect(await unknown.text()).not.toContain('secret detail');
  });

  it('answers 500 rather than break the response contract', async () => {
    const deps = createTestDeps();
    const facts = {
      ...deps.facts,
      fx: () => Promise.resolve({ base: 'EUR', quote: 'JPY', rate: -1, date: 'x', provider: 'x' }),
    };
    const res = await createApp(createTestDeps({ facts })).request(`${API_PATHS.fx}?base=EUR&quote=JPY`);
    expect(res.status).toBe(500);
  });

  it('rate limits model routes, and data routes at four times that', async () => {
    const limited = createApp(createTestDeps({ env: { rateLimitPerMinute: 1 } }));
    const headers = { 'x-forwarded-for': '203.0.113.7' };
    const inspire = () => limited.request(API_PATHS.inspire, postJson({}, headers));
    expect((await inspire()).status).toBe(200);
    const second = await inspire();
    expect(second.status).toBe(429);
    expect(second.headers.get('retry-after')).toBeTruthy();
    // the limit is shared by the model routes
    expect((await limited.request(API_PATHS.chat, postJson({}, headers))).status).toBe(429);

    const fx = () => limited.request(`${API_PATHS.fx}?base=EUR&quote=JPY`, { headers });
    for (let i = 0; i < 4; i++) expect((await fx()).status).toBe(200);
    expect((await fx()).status).toBe(429);
    for (let i = 0; i < 9; i++) {
      expect((await limited.request(API_PATHS.health, { headers })).status).toBe(200);
    }
  });

  it('allows only a few whole plans in ten minutes, and everything else goes on', async () => {
    const limited = createApp(createTestDeps({ env: { rateLimitPerMinute: 6 } }));
    const headers = { 'x-forwarded-for': '203.0.113.8' };
    // the body is not even looked at once the allowance is spent
    const post = (path: string) => limited.request(path, postJson({}, headers));
    expect((await post(API_PATHS.tripsGenerate)).status).toBe(400);
    expect((await post(API_PATHS.tripsRefine)).status).toBe(400);
    expect((await post(API_PATHS.tripsGenerate)).status).toBe(400);
    const refused = await post(API_PATHS.tripsRefine);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(500);
    expect((await post(API_PATHS.inspire)).status).toBe(200);
  });

  it.each([
    ['chat messages', API_PATHS.chat, 60],
    ['imports', API_PATHS.importUrl, 30],
    ['briefings', API_PATHS.destinationBrief, 30],
    ['place searches', API_PATHS.placesSearch, 300],
  ])('bounds how many %s one visitor may send in ten minutes', async (_, path, allowed) => {
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    const limited = createApp(createTestDeps({ env: { rateLimitPerMinute: 30 } }));
    const statuses: number[] = [];
    // as fast as the limits per minute let them through
    const pause = path === API_PATHS.placesSearch ? 600 : 2_100;
    for (let i = 0; i <= allowed; i++) {
      clock.mockReturnValue(start + i * pause);
      const headers = { 'x-forwarded-for': '203.0.113.9' };
      statuses.push((await limited.request(path, postJson({}, headers))).status);
    }
    expect(statuses.indexOf(429)).toBe(allowed);
    clock.mockRestore();
  });

  it('asks for sign-in on model routes when required', async () => {
    const guarded = createApp(
      createTestDeps({
        env: { authRequired: true, supabaseUrl: 'https://demo.supabase.co', supabaseAnonKey: 'anon' },
      }),
    );
    for (const path of [
      API_PATHS.tripsGenerate,
      API_PATHS.chat,
      API_PATHS.importUrl,
      API_PATHS.destinationBrief,
      API_PATHS.inspire,
      API_PATHS.profileLearn,
    ]) {
      const res = await guarded.request(path, postJson({}));
      expect(res.status, path).toBe(401);
      expect(await res.json()).toMatchObject({ error: { code: 'unauthorized' } });
    }
    expect((await guarded.request(`${API_PATHS.fx}?base=EUR&quote=JPY`)).status).toBe(200);
    expect((await guarded.request(API_PATHS.config)).status).toBe(200);
    // open-data lookups stay public
    expect((await guarded.request(`${API_PATHS.placesSearch}?q=museum`)).status).not.toBe(401);
  });

  it('asks for sign-in on billed lookups when required and Google Maps Platform is in use', async () => {
    const rate = { base: 'EUR', quote: 'JPY', rate: 160, date: '2027-01-01', provider: 'mock' };
    const guarded = createApp(
      createTestDeps({
        // out of demo mode the rate would be fetched for real
        facts: { ...createTestDeps().facts, fx: () => Promise.resolve(rate) },
        env: {
          mock: false,
          authRequired: true,
          supabaseUrl: 'https://demo.supabase.co',
          supabaseAnonKey: 'anon',
          googleMapsServerKey: 'server-key',
          googleMapsBrowserKey: 'browser-key',
        },
      }),
    );
    for (const path of [
      `${API_PATHS.placesSearch}?q=museum`,
      `${API_PATHS.placesAutocomplete}?input=rom`,
      `${API_PATHS.placesDetails}?id=abc`,
      `${API_PATHS.weather}?lat=41.9&lng=12.5&start=2027-03-01&days=3`,
    ]) {
      const res = await guarded.request(path);
      expect(res.status, path).toBe(401);
    }
    expect((await guarded.request(API_PATHS.routesLegs, postJson({}))).status).toBe(401);
    // an <img> cannot send a token, and exchange rates are free
    expect((await guarded.request(`${API_PATHS.placesPhoto}?name=x`)).status).not.toBe(401);
    expect((await guarded.request(`${API_PATHS.fx}?base=EUR&quote=JPY`)).status).toBe(200);
  });

  it('keeps paid routes shut when sign-in is required but cannot be checked', async () => {
    // AUTH_REQUIRED without Supabase: a forgotten or mistyped variable must not open the doors
    const app = createApp(createTestDeps({ env: { mock: false, authRequired: true } }));
    for (const path of [API_PATHS.tripsGenerate, API_PATHS.chat, API_PATHS.importText, API_PATHS.inspire]) {
      const res = await app.request(path, postJson({}));
      expect(res.status, path).toBe(503);
      expect(await res.json()).toMatchObject({ error: { code: 'provider_unavailable' } });
    }
    expect((await app.request(API_PATHS.config)).status).toBe(200);
  });
});
