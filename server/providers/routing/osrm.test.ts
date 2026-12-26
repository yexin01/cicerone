import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodePolyline } from '../../../shared/engine/geo.ts';
import { TransportOptionSchema } from '../../../shared/schemas.ts';
import type { ChainQuery, RoutePoint } from '../../types.ts';
import { status, stubFetch, testContext, type Call } from './__fixtures__/context.ts';
import routeFixture from './__fixtures__/osrm-route.json' with { type: 'json' };
import tableFixture from './__fixtures__/osrm-table.json' with { type: 'json' };
import { fakeClock, never, settle } from '../places/testkit.ts';
import { RouterBusyError } from './common.ts';
import { createOsrmRouting } from './osrm.ts';

const A = { lat: 41.89021, lng: 12.49223 };
const B = { lat: 41.89502, lng: 12.48228 };
const C = { lat: 41.89862, lng: 12.47685 };
const points: RoutePoint[] = [A, B, C].map((location) => ({ location }));
const query = (extra: Partial<ChainQuery> = {}): ChainQuery => ({ points, modes: ['walk'], ...extra });

/** A route answer with one leg per pair of the requested coordinates. */
const route = (call: Call) => ({
  code: 'Ok',
  routes: [
    {
      legs: Array.from({ length: call.url.pathname.split(';').length - 1 }, () => ({
        distance: 100,
        duration: 61,
        steps: [],
      })),
    },
  ],
});
const spaced = (n: number): RoutePoint[] =>
  Array.from({ length: n }, (_, i) => ({ location: { lat: 41 + i / 100, lng: 12 } }));

describe('OSRM', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('routes a whole day in one request per profile, at most one request a second', async () => {
    vi.useFakeTimers();
    const sentAt: number[] = [];
    const calls = stubFetch(() => {
      sentAt.push(Date.now());
      return routeFixture;
    });
    const pending = createOsrmRouting(testContext()).computeChain?.(
      query({ modes: ['walk', 'bicycle', 'drive', 'transit'] }),
    );
    await vi.advanceTimersByTimeAsync(5_000);
    const legs = await pending;

    expect(calls.map((c) => `${c.url.origin}${c.url.pathname}`)).toEqual(
      ['routed-foot', 'routed-bike', 'routed-car'].map(
        (profile) =>
          `https://routing.openstreetmap.de/${profile}/route/v1/driving/` +
          '12.49223,41.89021;12.48228,41.89502;12.47685,41.89862',
      ),
    );
    expect(Object.fromEntries(calls[0]?.url.searchParams ?? [])).toEqual({
      overview: 'false',
      geometries: 'polyline',
      steps: 'true',
      continue_straight: 'false',
    });
    expect(calls[0]?.headers.get('user-agent')).toBe('Cicerone/test');
    expect(sentAt.map((t) => t - (sentAt[0] ?? 0))).toEqual([0, 1000, 2000]);

    expect(legs?.map((options) => options.map((o) => o.id))).toEqual([
      ['walk', 'bicycle', 'drive', 'taxi'],
      ['walk', 'bicycle', 'drive', 'taxi'],
    ]);
    // the taxi borrows the drive's figures, and no fare is made up for it
    expect(legs?.[0]?.[3]).toEqual({ ...legs?.[0]?.[2], id: 'taxi', mode: 'taxi', label: 'Taxi' });
    expect(legs?.[0]?.[0]).toMatchObject({
      mode: 'walk',
      label: 'Walk',
      durationMinutes: 17,
      distanceMeters: 1210,
      cost: 0,
      source: 'osrm',
    });
    expect(legs?.[1]?.[2]).not.toHaveProperty('cost');
    for (const option of legs?.flat() ?? []) TransportOptionSchema.parse(option);
    // the steps of one leg joined, without the repeated points
    expect(decodePolyline(legs?.[0]?.[0]?.polyline ?? '')).toEqual([A, { lat: 41.8925, lng: 12.4885 }, B]);
    expect(decodePolyline(legs?.[1]?.[0]?.polyline ?? '')).toHaveLength(3);
  });

  it('uses another server when configured', async () => {
    const calls = stubFetch(route);
    await createOsrmRouting(testContext({ osrmUrl: 'http://osrm.internal:5000/' })).computeChain?.(query());
    expect(calls[0]?.url.href).toMatch(/^http:\/\/osrm\.internal:5000\/routed-foot\/route\/v1\/driving\//);
  });

  it("does not make the owner's own server wait a second between requests", async () => {
    vi.useFakeTimers();
    const calls = stubFetch(route);
    const routing = createOsrmRouting(testContext({ osrmUrl: 'http://osrm.internal:5000' }));
    const days = Array.from({ length: 30 }, async (_, i) =>
      routing.computeChain?.(query({ points: spaced(i + 2).slice(i) })),
    );
    // more than the public server would let wait
    await vi.advanceTimersByTimeAsync(100);
    expect((await Promise.all(days)).every((legs) => legs?.[0]?.length === 1)).toBe(true);
    expect(calls).toHaveLength(30);
  });

  it('caches every pair and only asks for what is new', async () => {
    vi.useFakeTimers();
    const calls = stubFetch(route);
    const routing = createOsrmRouting(testContext());
    await routing.computeChain?.(query({ points: points.slice(0, 2) }));
    const second = routing.computeChain?.(query());
    await vi.advanceTimersByTimeAsync(1_000);
    const legs = await second;
    const again = await routing.computeChain?.(query());
    expect(calls).toHaveLength(2);
    expect(calls[1]?.url.pathname).toMatch(/12\.48228,41\.89502;12\.47685,41\.89862$/);
    expect(again).toEqual(legs);
    expect(legs?.every((options) => options.length === 1)).toBe(true);
  });

  it('does not send the same question twice while it is on its way', async () => {
    const calls = stubFetch(route);
    const routing = createOsrmRouting(testContext());
    await Promise.all([routing.computeChain?.(query()), routing.computeChain?.(query())]);
    expect(calls).toHaveLength(1);
  });

  it('isolates a stop that cannot be reached and remembers that there is no route', async () => {
    vi.useFakeTimers();
    const stops = [A, B, { lat: 41.7, lng: 12.1 }, C].map((location) => ({ location }));
    const calls = stubFetch((call) =>
      call.url.pathname.includes('12.1,41.7') ? status(400, { code: 'NoSegment' }) : route(call),
    );
    const routing = createOsrmRouting(testContext());
    const pending = routing.computeChain?.(query({ points: stops }));
    await vi.advanceTimersByTimeAsync(10_000);
    const legs = await pending;
    expect(legs?.map((options) => options.length)).toEqual([1, 0, 0]);
    const sent = calls.length;
    await routing.computeChain?.(query({ points: stops }));
    expect(calls).toHaveLength(sent);
  });

  describe('a day that starts and ends in town, with two stops on an island', () => {
    const town = (n: number) => ({ location: { lat: 40.63 + n / 1000, lng: 14.6 } });
    const island = (n: number) => ({ location: { lat: 40.55 + n / 1000, lng: 14.24 } });
    const day = [town(1), town(2), island(1), island(2), town(3), town(4)];
    /** The car ferry does not run, so no road connects 14.6 with 14.24. */
    const withoutFerry = (call: Call) =>
      call.url.pathname.includes('14.6,') && call.url.pathname.includes('14.24,')
        ? status(400, { code: 'NoRoute' })
        : route(call);

    it('is taken apart at the crossings', async () => {
      fakeClock();
      const calls = stubFetch(withoutFerry);
      const routing = createOsrmRouting(testContext());
      const legs = await settle(routing.routeLegs!({ points: day, modes: ['drive'] }));
      expect(legs.map(({ options }) => options.length > 0)).toEqual([true, false, true, false, true]);
      expect(legs.map(({ unreachable }) => unreachable)).toEqual([[], ['drive'], [], ['drive'], []]);
      // the day, then the first crossing with what is before and after it, then the second one
      expect(calls).toHaveLength(7);
    });

    it('keeps what is known when the time is up', async () => {
      fakeClock();
      // the town answers, and whatever has to do with the island takes forever
      const calls = stubFetch((call) =>
        calls.length > 1 && call.url.pathname.includes('14.24,') ? never() : withoutFerry(call),
      );
      const stop = new AbortController();
      setTimeout(() => stop.abort(), 4_000);
      const legs = await settle(
        createOsrmRouting(testContext()).routeLegs!({
          points: day,
          modes: ['drive'],
          signal: stop.signal,
        }),
      );
      expect(legs.map(({ options }) => options.length > 0)).toEqual([true, false, false, false, false]);
      expect(legs.flatMap(({ unreachable }) => unreachable)).toEqual([]);
    });
  });

  describe('where cars do not get', () => {
    /** Two sights of Venice, both of which the car profile takes to the same car park. */
    const rialto = { lat: 45.438, lng: 12.3359 };
    const sanMarco = { lat: 45.4343, lng: 12.3388 };
    const rennes = { lat: 48.1173, lng: -1.6778 };
    const montSaintMichel = { lat: 48.636, lng: -1.5114 };
    const near = { lat: rialto.lat + 0.0027, lng: rialto.lng };

    it.each([
      ['two places far from any road', 'drive', [rialto, sanMarco], [1300, 1600], 0, []],
      ['the walk to the car and from it is the whole way', 'drive', [rialto, near], [160, 170], 40, []],
      [
        'a long drive ends before a village without cars',
        'drive',
        [rennes, montSaintMichel],
        [5, 2100],
        70_000,
        ['drive', 'taxi'],
      ],
      ['a pedestrian zone', 'drive', [rialto, sanMarco], [90, 120], 900, ['drive', 'taxi']],
      ['a bicycle has to stay outside as well', 'bicycle', [rialto, sanMarco], [1300, 1600], 0, []],
      ['the middle of a lake', 'walk', [rialto, sanMarco], [10, 700], 200, ['walk']],
      ['no path for miles', 'walk', [rennes, montSaintMichel], [10, 9000], 200, []],
    ] as const)('%s', async (_name, mode, places, gaps, meters, expected) => {
      stubFetch(() => ({
        code: 'Ok',
        routes: [{ legs: [{ distance: meters, duration: meters / 10, steps: [] }] }],
        waypoints: gaps.map((distance) => ({ distance, name: '', location: [12, 45] })),
      }));
      const [leg] =
        (await createOsrmRouting(testContext()).routeLegs?.({
          points: places.map((location) => ({ location })),
          modes: [mode],
        })) ?? [];
      expect(leg?.options.map((o) => o.id)).toEqual(expected);
      expect(leg?.unreachable).toEqual(expected.length > 0 ? [] : [mode]);
    });

    it.each([
      // a small island has paths that the map lacks; nobody takes a bus for that
      ['a short walk', 'walk', 1400],
      // the owner's own server may hold a single country
      ['a place its map does not cover', 'drive', 900_000],
    ] as const)('leaves %s open to an estimate', async (_name, mode, gap) => {
      stubFetch(() => ({
        code: 'Ok',
        routes: [{ legs: [{ distance: 0, duration: 0, steps: [] }] }],
        waypoints: [{ distance: gap }, { distance: gap }],
      }));
      const points = [rialto, sanMarco].map((location) => ({ location }));
      const legs = await createOsrmRouting(testContext()).routeLegs?.({ points, modes: [mode] });
      expect(legs).toEqual([{ options: [], unreachable: [] }]);
    });

    it('never makes a walk shorter than the straight line', async () => {
      // both places are taken to the same corner
      stubFetch(() => ({
        code: 'Ok',
        routes: [{ legs: [{ distance: 0, duration: 0, steps: [] }] }],
        waypoints: [{ distance: 150 }, { distance: 160 }],
      }));
      const points = [rialto, near].map((location) => ({ location }));
      const [leg] =
        (await createOsrmRouting(testContext()).computeChain?.({ points, modes: ['walk'] })) ?? [];
      expect(leg?.[0]).toMatchObject({ distanceMeters: 300, durationMinutes: 4 });
    });
  });

  it('breaks very long days into requests the server accepts', async () => {
    vi.useFakeTimers();
    const calls = stubFetch(route);
    const pending = createOsrmRouting(testContext()).computeChain?.(query({ points: spaced(30) }));
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await pending)?.every((options) => options.length === 1)).toBe(true);
    expect(calls.map((c) => c.url.pathname.split(';').length)).toEqual([25, 6]);
  });

  it('does not send what was queued behind a request that got no answer', async () => {
    const calls = stubFetch(() => status(503));
    await expect(
      createOsrmRouting(testContext()).computeChain?.(query({ modes: ['walk', 'bicycle', 'drive'] })),
    ).rejects.toMatchObject({ code: 'upstream_error' });
    expect(calls).toHaveLength(1);
  });

  it('turns away callers once the queue is long, without sending anything for them', async () => {
    vi.useFakeTimers();
    const calls = stubFetch(route);
    const routing = createOsrmRouting(testContext());
    const controller = new AbortController();
    const requests = Array.from({ length: 9 }, async (_, i) =>
      routing.computeChain?.(query({ points: spaced(i + 2).slice(i), signal: controller.signal })),
    );
    const results = Promise.allSettled(requests);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    const settled = await results;
    const reasons = settled.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
    expect(reasons.filter((r) => r instanceof RouterBusyError)).toHaveLength(1);
    // cancelled requests leave the queue: only the first one was ever sent
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toHaveLength(1);
  });

  it('reports a refused request and an unreadable answer', async () => {
    stubFetch(() => status(400, { code: 'InvalidQuery' }));
    await expect(createOsrmRouting(testContext()).computeChain?.(query())).rejects.toMatchObject({
      details: { upstreamStatus: 400 },
    });
    stubFetch(() => ({ code: 'Ok', routes: [] }));
    await expect(createOsrmRouting(testContext()).computeChain?.(query())).rejects.toMatchObject({
      code: 'upstream_error',
    });
  });

  it('never asks about public transport', async () => {
    const calls = stubFetch(route);
    const routing = createOsrmRouting(testContext());
    await expect(routing.computeChain?.(query({ modes: ['transit'] }))).resolves.toEqual([[], []]);
    const matrix = await routing.computeMatrix({ points, mode: 'transit' });
    expect(matrix.durationsMinutes[0]).toEqual([0, null, null]);
    expect(calls).toHaveLength(0);
  });

  it('builds a matrix with the table service, with null for unreachable pairs', async () => {
    const calls = stubFetch(() => tableFixture);
    const routing = createOsrmRouting(testContext());
    const matrix = await routing.computeMatrix({ points: [...points, { address: 'x' }], mode: 'drive' });

    expect(calls[0]?.url.pathname).toBe(
      '/routed-car/table/v1/driving/12.49223,41.89021;12.48228,41.89502;12.47685,41.89862',
    );
    expect(calls[0]?.url.searchParams.get('annotations')).toBe('duration,distance');
    expect(matrix).toEqual({
      durationsMinutes: [
        [0, 4, null, null],
        [4, 0, 5, null],
        [null, 4, 0, null],
        [null, null, null, 0],
      ],
      distancesMeters: [
        [0, 1887, null, null],
        [1824, 0, 2838, null],
        [null, 2362, 0, null],
        [null, null, null, 0],
      ],
    });
    await routing.computeMatrix({ points, mode: 'drive' });
    expect(calls).toHaveLength(1);
  });

  it('stops when the request is cancelled', async () => {
    const calls = stubFetch(route);
    await expect(
      createOsrmRouting(testContext()).computeChain?.(query({ signal: AbortSignal.abort() })),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(calls).toHaveLength(0);
  });

  it('is credited together with OpenStreetMap', () => {
    expect(createOsrmRouting(testContext()).attribution?.()).toBe(
      '© OpenStreetMap contributors · Routing by OSRM',
    );
  });
});
