import { describe, expect, it, vi } from 'vitest';
import { LegsResponseSchema, MatrixResponseSchema } from '../../shared/api.ts';
import type { TransportOption } from '../../shared/schemas.ts';
import { createApp } from '../app.ts';
import { createFallbackRouting } from '../providers/routing/chain.ts';
import { createEstimateRouting } from '../providers/routing/estimate.ts';
import { createTestDeps, postJson } from '../testing.ts';
import type { ChainQuery, RoutingProvider } from '../types.ts';

const A = { location: { lat: 41.89, lng: 12.49 } };
const B = { location: { lat: 41.9, lng: 12.48 } };
const C = { location: { lat: 41.91, lng: 12.47 } };
const D = { location: { lat: 41.92, lng: 12.46 } };

/** A provider that records its chain calls and answers each pair as measured by `source`. */
function setup(source: 'osrm' | 'estimate' = 'osrm') {
  const option: TransportOption = { id: 'walk', mode: 'walk', label: 'Walk', durationMinutes: 5, source };
  const computeChain = vi.fn((q: ChainQuery) => Promise.resolve(q.points.slice(1).map(() => [option])));
  const routing: RoutingProvider = {
    ...createEstimateRouting(),
    id: 'osrm',
    computeChain,
    attribution: () => '© OpenStreetMap contributors',
  };
  const app = createApp(createTestDeps({ routing }));
  const post = async (body: object) => {
    const res = await app.request('/api/routes/legs', postJson(body));
    return { res, body: await res.json() };
  };
  return { app, computeChain, post };
}

const asked = (computeChain: ReturnType<typeof setup>['computeChain']) =>
  computeChain.mock.calls.map(([q]) => q);

describe('POST /routes/legs', () => {
  it('routes each run of connected legs as one chain and keeps the ids in order', async () => {
    const { computeChain, post } = setup();
    const { res, body } = await post({
      legs: [
        { id: 'ab', origin: A, destination: B },
        { id: 'bc', origin: B, destination: C },
        { id: 'da', origin: D, destination: A },
      ],
      modes: ['walk'],
      currency: 'CHF',
      travelers: 3,
      lang: 'it',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(asked(computeChain).map((q) => q.points)).toEqual([
      [A, B, C],
      [D, A],
    ]);
    expect(asked(computeChain)[0]).toMatchObject({ currency: 'CHF', travelers: 3, languageCode: 'it' });
    const reply = LegsResponseSchema.parse(body);
    expect(reply.legs.map((leg) => leg.id)).toEqual(['ab', 'bc', 'da']);
    expect(reply).toMatchObject({ provider: 'osrm', attribution: '© OpenStreetMap contributors' });
  });

  it.each([
    // the clocks go forward on 2027-03-28 in Rome
    ['the day before the clocks change', '2027-03-27', '09:00', '2027-03-27T08:00:00.000Z'],
    ['the day they change', '2027-03-28', '09:00', '2027-03-28T07:00:00.000Z'],
    ['a time the change skips', '2027-03-28', '02:30', '2027-03-28T01:30:00.000Z'],
    ['a time that happens twice', '2027-10-31', '02:30', '2027-10-31T00:30:00.000Z'],
    ['no time of its own', '2027-03-27', undefined, '2027-03-27T09:00:00.000Z'],
  ])('reads the local departure time on %s', async (_name, date, departureTime, expected) => {
    const { computeChain, post } = setup();
    await post({
      legs: [{ id: 'ab', origin: A, destination: B, departureTime }],
      date,
      timeZone: 'Europe/Rome',
    });
    expect(asked(computeChain)[0]?.departureTime).toBe(expected);
    expect(asked(computeChain)[0]?.departureTimes).toEqual([expected]);
  });

  it('gives transit the departure time of every leg in a chain', async () => {
    const { computeChain, post } = setup();
    await post({
      legs: [
        { id: 'ab', origin: A, destination: B, departureTime: '10:00' },
        { id: 'bc', origin: B, destination: C, departureTime: '15:30' },
      ],
      date: '2027-04-05',
      timeZone: 'Asia/Tokyo',
    });
    expect(asked(computeChain)[0]?.departureTimes).toEqual([
      '2027-04-05T01:00:00.000Z',
      '2027-04-05T06:30:00.000Z',
    ]);
  });

  it('leaves the departure open without both a date and a time zone', async () => {
    const { computeChain, post } = setup();
    await post({ legs: [{ id: 'ab', origin: A, destination: B, departureTime: '10:00' }], modes: ['walk'] });
    expect(asked(computeChain)[0]?.departureTime).toBeUndefined();
  });

  it('refuses an unknown time zone', async () => {
    const { post } = setup();
    const { res } = await post({
      legs: [{ id: 'ab', origin: A, destination: B }],
      date: '2027-04-05',
      timeZone: 'Mars/Olympus',
    });
    expect(res.status).toBe(400);
  });

  it('credits nobody for figures that are only estimates', async () => {
    const { post } = setup('estimate');
    const { body } = await post({ legs: [{ id: 'ab', origin: A, destination: B }] });
    expect(body).not.toHaveProperty('attribution');
    expect(body).toHaveProperty('provider', 'estimate');
  });
});

describe('the size of routing requests', () => {
  it('refuses overlong strings, which would reach the provider and its cache keys', async () => {
    const { app, computeChain } = setup();
    const long = 'a'.repeat(10_000);
    const leg = { id: '1', origin: A, destination: B };
    for (const body of [
      { legs: [{ ...leg, origin: { address: long } }] },
      { legs: [{ ...leg, destination: { placeId: long } }] },
      { legs: [{ ...leg, id: long }] },
      { legs: [leg], timeZone: long },
    ]) {
      expect((await app.request('/api/routes/legs', postJson(body))).status).toBe(400);
    }
    const matrix = { points: [A, { address: long }] };
    expect((await app.request('/api/routes/matrix', postJson(matrix))).status).toBe(400);
    expect(computeChain).not.toHaveBeenCalled();
  });
});

describe('POST /routes/matrix', () => {
  it('answers with the provider name and is never cached', async () => {
    const { app } = setup();
    const res = await app.request('/api/routes/matrix', postJson({ points: [A, B] }));
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(MatrixResponseSchema.parse(await res.json()).provider).toBe('osrm');
  });

  it('does not pass estimates off under the name of a router', async () => {
    const routing = createFallbackRouting([
      { ...createEstimateRouting(), id: 'osrm', computeMatrix: () => Promise.reject(new Error('down')) },
      createEstimateRouting(),
    ]);
    const res = await createApp(createTestDeps({ routing })).request(
      '/api/routes/matrix',
      postJson({ points: [A, B] }),
    );
    expect(MatrixResponseSchema.parse(await res.json()).provider).toBe('estimate');
  });
});

describe('the price of routing requests', () => {
  const headers = { 'x-real-ip': '203.0.113.9' };
  const grid = (n: number, row: number) =>
    Array.from({ length: n }, (_, i) => ({ location: { lat: 41 + row / 1000, lng: 12 + i / 1000 } }));

  function priced() {
    let elements = 0;
    let computations = 0;
    const routing: RoutingProvider = {
      ...createEstimateRouting(),
      computeChain: (q) => {
        computations += q.modes.length;
        return Promise.resolve(q.points.slice(1).map(() => []));
      },
      computeMatrix: (q) => {
        elements += q.points.length ** 2;
        return Promise.resolve({ durationsMinutes: [], distancesMeters: [] });
      },
    };
    const app = createApp(createTestDeps({ routing, env: { rateLimitPerMinute: 30 } }));
    return { app, billed: () => ({ elements, computations }) };
  }

  it('limits the elements of matrices, which are billed one by one', async () => {
    const { app, billed } = priced();
    const statuses: number[] = [];
    for (let i = 0; i < 40; i++) {
      const res = await app.request('/api/routes/matrix', postJson({ points: grid(25, i) }, headers));
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 3)).toEqual([200, 200, 429]);
    expect(billed().elements).toBe(1250);
    // an ordinary day is still cheap enough for someone else
    const other = await app.request(
      '/api/routes/matrix',
      postJson({ points: grid(6, 0) }, { 'x-real-ip': '203.0.113.10' }),
    );
    expect(other.status).toBe(200);
  });

  it('counts a request for many unconnected legs as what it is', async () => {
    const { app, billed } = priced();
    const legs = Array.from({ length: 40 }, (_, i) => ({
      id: String(i),
      origin: { location: { lat: 1 + i / 100, lng: 2 } },
      destination: { location: { lat: 3 + i / 100, lng: 4 } },
    }));
    const body = { legs, modes: ['walk', 'bicycle', 'drive', 'transit'] };
    let refused;
    for (let i = 0; i < 12 && !refused; i++) {
      const res = await app.request('/api/routes/legs', postJson(body, headers));
      if (res.status === 429) refused = res;
    }
    expect(refused?.headers.get('retry-after')).toMatch(/^\d+$/);
    expect(billed().computations).toBeLessThanOrEqual(1250);
  });

  it('leaves room for the legs of a month-long trip, day by day', async () => {
    const { app } = priced();
    for (let day = 0; day < 30; day++) {
      const points = grid(10, day);
      const legs = points.slice(1).map((destination, i) => ({ id: `${i}`, origin: points[i], destination }));
      const res = await app.request('/api/routes/legs', postJson({ legs }, headers));
      expect(res.status, `day ${day + 1}`).toBe(200);
    }
  });
});
