import { afterEach, describe, expect, it, vi } from 'vitest';
import { TransportOptionSchema } from '../../../shared/schemas.ts';
import type { ChainQuery, RoutePoint } from '../../types.ts';
import { fakeClock, never, settle } from '../places/testkit.ts';
import { status, stubFetch, testContext, type Call } from './__fixtures__/context.ts';
import dayFixture from './__fixtures__/google-day.json' with { type: 'json' };
import matrixFixture from './__fixtures__/google-matrix.json' with { type: 'json' };
import transitFixture from './__fixtures__/google-transit.json' with { type: 'json' };
import { createGoogleRouting, transitDeparture } from './google.ts';

const COMPUTE = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const DAY_MASK = 'routes.legs.distanceMeters,routes.legs.duration,routes.legs.polyline.encodedPolyline';
const TRANSIT_MASK =
  'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.travelAdvisory.transitFare';

const A = { lat: 41.89021, lng: 12.49223 };
const B = { lat: 41.89502, lng: 12.48228 };
const C = { lat: 41.89862, lng: 12.47685 };
const points: RoutePoint[] = [A, B, C].map((location) => ({ location }));
const at = ({ lat, lng }: { lat: number; lng: number }) => ({
  location: { latLng: { latitude: lat, longitude: lng } },
});

interface Body {
  origin: unknown;
  destination: unknown;
  intermediates?: unknown[];
  travelMode: string;
  departureTime?: string;
  routingPreference?: string;
}

const bodyOf = (call: Call | undefined) => call?.body as Body;
const isTransit = (call: Call) => bodyOf(call).travelMode === 'TRANSIT';
/** The documented shapes, chosen by travel mode. */
const google = (call: Call) => (isTransit(call) ? transitFixture : dayFixture);
/** A day answer with as many legs as the request has pairs. */
const legsFor = (call: Call) => ({
  routes: [
    {
      legs: Array.from({ length: (bodyOf(call).intermediates?.length ?? 0) + 1 }, () => ({
        distanceMeters: 100,
        duration: '61s',
      })),
    },
  ],
});

const query = (extra: Partial<ChainQuery> = {}): ChainQuery => ({
  points,
  modes: ['walk'],
  currency: 'EUR',
  travelers: 2,
  ...extra,
});

describe('a day of walking, cycling and driving', () => {
  it('costs one request per mode, within the Essentials SKU', async () => {
    const calls = stubFetch(google);
    const legs = await createGoogleRouting(testContext()).computeChain?.(
      query({ modes: ['walk', 'drive', 'bicycle'], departureTime: '2027-03-02T08:00:00.000Z' }),
    );

    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.url.href).toBe(COMPUTE);
      expect(call.method).toBe('POST');
      expect(call.headers.get('x-goog-api-key')).toBe('server-key');
      expect(call.headers.get('x-goog-fieldmask')).toBe(DAY_MASK);
      expect(call.headers.get('content-type')).toBe('application/json');
    }
    expect(calls[0]?.body).toEqual({
      origin: at(A),
      intermediates: [at(B)],
      destination: at(C),
      travelMode: 'WALK',
      polylineQuality: 'OVERVIEW',
    });
    expect(calls[1]?.body).toMatchObject({ travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE' });
    expect(calls[1]?.body).not.toHaveProperty('departureTime');
    expect(calls[2]?.body).toMatchObject({ travelMode: 'BICYCLE' });
    expect(calls[2]?.body).not.toHaveProperty('routingPreference');

    expect(legs?.map((options) => options.map((o) => o.id))).toEqual([
      ['walk', 'drive', 'taxi', 'bicycle'],
      ['walk', 'drive', 'taxi', 'bicycle'],
    ]);
    expect(legs?.[0]?.[0]).toEqual({
      id: 'walk',
      mode: 'walk',
      label: 'Walk',
      durationMinutes: 16,
      distanceMeters: 1210,
      cost: 0,
      polyline: 'ytt~Fm{fkAiMhVwNze@',
      source: 'google',
    });
    // 510 s is rounded up
    expect(legs?.[1]?.[0]?.durationMinutes).toBe(9);
    expect(legs?.[0]?.[1]).not.toHaveProperty('cost');
    for (const option of legs?.flat() ?? []) TransportOptionSchema.parse(option);
  });

  it('derives a taxi from the drive with a rough fare, in euros only', async () => {
    stubFetch(google);
    const routing = createGoogleRouting(testContext());
    const taxi = async (extra: Partial<ChainQuery>) =>
      (await routing.computeChain?.(query({ modes: ['drive'], ...extra })))?.[0]?.[1];

    // 3.50 + 1.30 × 1.21 km + 0.25 × 16 min = 9.07 per car
    await expect(taxi({})).resolves.toMatchObject({
      id: 'taxi',
      mode: 'taxi',
      label: 'Taxi',
      durationMinutes: 16,
      cost: 9,
      summary: 'Fare is a rough estimate',
      source: 'google',
    });
    await expect(taxi({ travelers: 5 })).resolves.toMatchObject({ cost: 18 });
    for (const currency of ['USD', 'JPY', undefined]) {
      const option = await taxi({ currency });
      expect(option).not.toHaveProperty('cost');
      expect(option).not.toHaveProperty('summary');
    }
  });

  it('prefers Google place ids and ignores the ids of other providers', async () => {
    const calls = stubFetch(legsFor);
    await createGoogleRouting(testContext()).computeChain?.(
      query({
        points: [
          { placeId: 'ChIJrTLr-GyuEmsRBfy61i59si0', location: A },
          { placeId: 'osm:node/123', location: B },
          { placeId: 'places/ChIJ_second', address: 'Via Roma 1' },
          { address: 'Piazza Navona, Rome' },
        ],
      }),
    );
    expect(calls[0]?.body).toMatchObject({
      origin: { placeId: 'ChIJrTLr-GyuEmsRBfy61i59si0' },
      intermediates: [at(B), { placeId: 'ChIJ_second' }],
      destination: { address: 'Piazza Navona, Rome' },
    });
  });

  it('repeats a refused request with coordinates, in case a place id is stale', async () => {
    const calls = stubFetch((call, i) =>
      i === 0 ? status(404, { error: { code: 404, message: 'Place not found' } }) : legsFor(call),
    );
    const legs = await createGoogleRouting(testContext()).computeChain?.(
      query({
        points: [
          { placeId: 'ChIJstale', location: A },
          { placeId: 'ChIJother', location: B },
        ],
      }),
    );
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toMatchObject({ origin: at(A), destination: at(B) });
    expect(legs?.[0]?.[0]?.source).toBe('google');
  });

  it('splits long days so that no request has more than ten intermediates', async () => {
    const calls = stubFetch(legsFor);
    const many = Array.from({ length: 25 }, (_, i) => ({ location: { lat: 41 + i / 1000, lng: 12 } }));
    const legs = await createGoogleRouting(testContext()).computeChain?.(query({ points: many }));
    expect(calls.map((c) => bodyOf(c).intermediates?.length)).toEqual([10, 10, 1]);
    expect(bodyOf(calls[1]).origin).toEqual(bodyOf(calls[0]).destination);
    expect(legs).toHaveLength(24);
    expect(legs?.every((options) => options.length === 1)).toBe(true);
  });

  it('isolates a pair without a route instead of losing the whole day', async () => {
    const island = { lat: 41.7, lng: 12.1 };
    const stops = [A, B, C, island, A].map((location) => ({ location }));
    const calls = stubFetch((call) => (JSON.stringify(call.body).includes('41.7,') ? {} : legsFor(call)));
    const legs = await createGoogleRouting(testContext()).computeChain?.(query({ points: stops }));
    expect(legs?.map((options) => options.length)).toEqual([1, 1, 0, 0]);
    expect(calls.length).toBeLessThanOrEqual(5);
  });

  it('gives up after a few requests where there is no coverage at all', async () => {
    const calls = stubFetch(() => ({}));
    const many = Array.from({ length: 12 }, (_, i) => ({ location: { lat: 37 + i / 100, lng: 127 } }));
    const legs = await createGoogleRouting(testContext()).computeChain?.(query({ points: many }));
    expect(legs?.every((options) => options.length === 0)).toBe(true);
    expect(calls).toHaveLength(9);
  });

  it('answers an identical question from memory for a few minutes', async () => {
    const calls = stubFetch(google);
    const routing = createGoogleRouting(testContext());
    await routing.computeChain?.(query());
    await routing.computeChain?.(query());
    expect(calls).toHaveLength(1);
  });

  it('routes a single leg as a chain of two points', async () => {
    const calls = stubFetch(legsFor);
    const options = await createGoogleRouting(testContext()).computeLeg({
      origin: { location: A },
      destination: { location: B },
      modes: ['walk'],
    });
    expect(calls[0]?.body).not.toHaveProperty('intermediates');
    expect(options).toMatchObject([{ id: 'walk', durationMinutes: 2, distanceMeters: 100 }]);
  });

  it('does nothing for a cancelled request', async () => {
    const calls = stubFetch(google);
    await expect(
      createGoogleRouting(testContext()).computeChain?.(query({ signal: AbortSignal.abort() })),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(calls).toHaveLength(0);
  });
});

describe('public transport', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const timed = { modes: ['walk' as const, 'transit' as const], departureTime: '2027-03-02T08:00:00.000Z' };

  it('asks only about long walks, without any step content in EEA mode', async () => {
    const calls = stubFetch(google);
    const legs = await createGoogleRouting(testContext()).computeChain?.(
      query({
        ...timed,
        departureTimes: ['2027-03-02T09:30:00.000Z', '2027-03-02T12:00:00.000Z'],
      }),
    );
    // the walking answer says 16 and 9 minutes, so only the first leg is worth a second request
    const transit = calls.filter(isTransit);
    expect(transit).toHaveLength(1);
    expect(transit[0]?.headers.get('x-goog-fieldmask')).toBe(TRANSIT_MASK);
    expect(calls.map((c) => c.headers.get('x-goog-fieldmask')).join()).not.toMatch(/steps|description/);
    expect(transit[0]?.body).toEqual({
      origin: at(A),
      destination: at(B),
      travelMode: 'TRANSIT',
      departureTime: '2027-03-02T09:30:00.000Z',
      languageCode: 'en',
    });
    expect(legs?.[0]?.[1]).toEqual({
      id: 'transit',
      mode: 'transit',
      label: 'Public transport',
      durationMinutes: 15,
      distanceMeters: 2900,
      // the fare is per person
      cost: 3,
      polyline: 'ytt~Fm{fkAiMhVwNze@',
      source: 'google',
    });
    expect(legs?.[1]?.map((o) => o.id)).toEqual(['walk']);
  });

  it('names lines, stops, changes and operators outside the EEA', async () => {
    const calls = stubFetch(google);
    const legs = await createGoogleRouting(testContext({ googleMapsEea: false })).computeChain?.(
      query({ ...timed, languageCode: 'it' }),
    );
    const transit = calls.find(isTransit);
    expect(transit?.headers.get('x-goog-fieldmask')).toBe(
      `${TRANSIT_MASK},routes.legs.steps.travelMode,routes.legs.steps.transitDetails.stopCount,` +
        'routes.legs.steps.transitDetails.transitLine.name,' +
        'routes.legs.steps.transitDetails.transitLine.nameShort,' +
        'routes.legs.steps.transitDetails.transitLine.vehicle.type,' +
        'routes.legs.steps.transitDetails.transitLine.agencies.name',
    );
    expect(transit?.body).toMatchObject({ languageCode: 'it' });
    expect(legs?.[0]?.[1]).toMatchObject({
      label: 'Metro B + Bus 64',
      summary: 'Metro B → Bus 64 · 4 stops · 1 change · ATAC',
    });
  });

  it('does not convert a fare from another currency', async () => {
    stubFetch(google);
    const legs = await createGoogleRouting(testContext()).computeChain?.(
      query({ ...timed, currency: 'USD' }),
    );
    expect(legs?.[0]?.[1]).not.toHaveProperty('cost');
  });

  it('judges the walk by distance when walking was not asked for', async () => {
    const calls = stubFetch(google);
    await createGoogleRouting(testContext()).computeChain?.(query({ ...timed, modes: ['transit'] }));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toMatchObject({ origin: at(A), destination: at(B) });
  });

  it('never asks without a departure time, and says when the time is only typical', async () => {
    const calls = stubFetch(google);
    const legs = await createGoogleRouting(testContext()).computeChain?.(query({ modes: ['transit'] }));
    expect(bodyOf(calls[0]).departureTime).toBe('2027-03-02T09:00:00.000Z');
    expect(legs?.[0]?.[0]?.summary).toBe('Typical times');
  });

  it('leaves a leg without transit where Google has none', async () => {
    stubFetch((call) => (isTransit(call) ? {} : dayFixture));
    const legs = await createGoogleRouting(testContext()).routeLegs?.(query(timed));
    expect(legs?.[0]?.options.map((o) => o.id)).toEqual(['walk']);
    expect(legs?.[0]?.unreachable).toEqual(['transit']);
  });

  it('still tells the walks when public transport takes too long', async () => {
    fakeClock();
    const calls = stubFetch((call) => (isTransit(call) ? never() : dayFixture));
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 5_000);
    const long = Array.from({ length: 3 }, (_, i) => ({ location: { lat: 41.8 + i / 10, lng: 12.4 } }));
    const routing = createGoogleRouting(testContext());
    const legs = await settle(routing.routeLegs!(query({ ...timed, points: long, signal: stop.signal })));
    expect(calls.filter(isTransit).length).toBeGreaterThan(0);
    expect(legs.map(({ options }) => options.map((o) => o.id))).toEqual([['walk'], ['walk']]);
    // nobody has said that there is no connection
    expect(legs.flatMap(({ unreachable }) => unreachable)).toEqual([]);
  });

  it('takes "no route" for a fact only where Google knows the streets', async () => {
    const modeOf = (call: Call) => (call.body as { travelMode: string }).travelMode;
    const modes = ['walk' as const, 'drive' as const];
    // a town without cars
    stubFetch((call) => (modeOf(call) === 'DRIVE' ? {} : dayFixture));
    const town = await createGoogleRouting(testContext()).routeLegs?.(query({ modes }));
    expect(town?.[0]).toMatchObject({ options: [{ id: 'walk' }], unreachable: ['drive'] });
    // South Korea, where it has neither
    stubFetch(() => ({}));
    const seoul = await createGoogleRouting(testContext()).routeLegs?.(query({ modes }));
    expect(seoul?.[0]).toEqual({ options: [], unreachable: [] });
    // a request that Google does not accept says nothing about the way
    stubFetch((call) =>
      modeOf(call) === 'DRIVE' ? status(400, { error: { code: 400, message: 'Bad' } }) : dayFixture,
    );
    const refused = await createGoogleRouting(testContext()).routeLegs?.(query({ modes }));
    expect(refused?.[0]).toMatchObject({ options: [{ id: 'walk' }], unreachable: [] });
  });
});

describe('departure times', () => {
  const now = new Date('2027-03-01T09:00:00Z'); // a Monday
  const rome = { lat: 41.9, lng: 12.5 };

  it.each([
    ['the next weekday mid-morning', now, rome, '2027-03-02T09:00:00.000Z'],
    ['not a weekend', new Date('2027-03-05T09:00:00Z'), rome, '2027-03-08T09:00:00.000Z'],
    ['by local solar time', now, { lat: 35.7, lng: 139.7 }, '2027-03-02T01:00:00.000Z'],
  ])('without a time takes %s', (_name, clock, near, expected) => {
    expect(transitDeparture(undefined, near, clock)).toEqual({ time: expected, typical: true });
  });

  it('keeps a time inside the timetable window', () => {
    for (const time of ['2027-02-24T08:30:00.000Z', '2027-06-07T08:30:00.000Z']) {
      expect(transitDeparture(time, rome, now)).toEqual({ time, typical: false });
    }
  });

  it.each([
    ['a date beyond the timetables', '2027-10-04T08:30:00.000Z'],
    ['a date long past', '2027-01-04T08:30:00.000Z'],
  ])('moves %s by whole weeks', (_name, requested) => {
    const { time, typical } = transitDeparture(requested, rome, now);
    const moved = Date.parse(time) - now.getTime();
    expect(typical).toBe(true);
    expect(moved).toBeGreaterThan(-7 * 86_400_000);
    expect(moved).toBeLessThan(100 * 86_400_000);
    expect(Math.abs((Date.parse(time) - Date.parse(requested)) % (7 * 86_400_000))).toBe(0);
  });
});

describe('failures', () => {
  const badKey = {
    error: {
      code: 400,
      message: 'API key not valid. Please pass a valid API key.',
      details: [{ reason: 'API_KEY_INVALID' }],
    },
  };

  it('treats a bad key as the service being unusable, after one request per mode', async () => {
    const calls = stubFetch(() => status(400, badKey));
    await expect(
      createGoogleRouting(testContext()).computeChain?.(query({ modes: ['walk', 'drive', 'transit'] })),
    ).rejects.toMatchObject({ code: 'upstream_error', details: { upstreamStatus: 403 } });
    // no retrying stop by stop, and no transit requests after that
    expect(calls).toHaveLength(2);
  });

  it('recognises the array-wrapped error of the matrix method', async () => {
    stubFetch(() => status(400, [badKey]));
    await expect(
      createGoogleRouting(testContext()).computeMatrix({ points, mode: 'walk' }),
    ).rejects.toMatchObject({ details: { upstreamStatus: 403 } });
  });

  it('fails after one retry when the service is down', async () => {
    const calls = stubFetch(() => status(503));
    await expect(createGoogleRouting(testContext()).computeChain?.(query())).rejects.toMatchObject({
      details: { upstreamStatus: 503 },
    });
    expect(calls).toHaveLength(2);
  });

  it('stops asking about transit once the service turns out to be down', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ location: { lat: 41 + i / 50, lng: 12 } }));
    const calls = stubFetch(() => status(429));
    await expect(
      createGoogleRouting(testContext()).computeChain?.(query({ points: many, modes: ['transit'] })),
    ).rejects.toMatchObject({ code: 'rate_limited' });
    expect(calls.length).toBeLessThanOrEqual(8);
  }, 15_000);

  it('rejects an answer it cannot read', async () => {
    stubFetch(() => ({ routes: [{ legs: [{ duration: 'soon' }, {}] }] }));
    await expect(createGoogleRouting(testContext()).computeChain?.(query())).rejects.toMatchObject({
      code: 'upstream_error',
    });
  });
});

describe('matrix', () => {
  it('sends every point as origin and destination and places the answers by index', async () => {
    const calls = stubFetch(() => matrixFixture);
    const matrix = await createGoogleRouting(testContext()).computeMatrix({ points, mode: 'walk' });

    expect(calls[0]?.url.href).toBe('https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix');
    expect(calls[0]?.headers.get('x-goog-fieldmask')).toBe(
      'originIndex,destinationIndex,status,condition,distanceMeters,duration',
    );
    const stops = [A, B, C].map((p) => ({ waypoint: at(p) }));
    expect(calls[0]?.body).toEqual({ origins: stops, destinations: stops, travelMode: 'WALK' });
    expect(matrix).toEqual({
      durationsMinutes: [
        [0, 16, null],
        [16, 0, null],
        [null, null, 0],
      ],
      distancesMeters: [
        [0, 1210, null],
        [1180, 0, null],
        [null, null, 0],
      ],
    });
  });

  it('adds the traffic-free preference to drives and a departure time to transit', async () => {
    const calls = stubFetch(() => []);
    const routing = createGoogleRouting(testContext());
    await routing.computeMatrix({ points, mode: 'drive' });
    await routing.computeMatrix({ points, mode: 'transit' });
    expect(calls[0]?.body).toMatchObject({ routingPreference: 'TRAFFIC_UNAWARE' });
    expect(calls[1]?.body).toMatchObject({
      travelMode: 'TRANSIT',
      departureTime: '2027-03-02T09:00:00.000Z',
    });
  });

  it('leaves matrices beyond the element limits to the next provider', async () => {
    const calls = stubFetch(() => []);
    const many = Array.from({ length: 11 }, (_, i) => ({ location: { lat: 41 + i / 100, lng: 12 } }));
    const matrix = await createGoogleRouting(testContext()).computeMatrix({ points: many, mode: 'transit' });
    expect(calls).toHaveLength(0);
    expect(matrix.durationsMinutes[0]?.[1]).toBeNull();
    expect(matrix.durationsMinutes[1]?.[1]).toBe(0);
  });
});

describe('attribution', () => {
  it('credits Google and warns about walking and cycling routes', () => {
    expect(createGoogleRouting(testContext()).attribution?.()).toBe(
      'Powered by Google, ©2027 Google · Walking and cycling routes are in beta and may miss sidewalks or paths',
    );
  });
});
