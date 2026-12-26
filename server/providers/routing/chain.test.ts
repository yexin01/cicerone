import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LatLng, TransportOption, TravelMode } from '../../../shared/schemas.ts';
import { abortedError, AppError } from '../../lib/errors.ts';
import type { ChainQuery, LegQuery, MatrixQuery, RoutingProvider } from '../../types.ts';
import { fakeClock, settle } from '../places/testkit.ts';
import { createFallbackRouting } from './chain.ts';
import { RouterBusyError, type ChainedProvider } from './common.ts';
import { createEstimateRouting, estimateOptions } from './estimate.ts';

const home: LatLng = { lat: 41.9, lng: 12.5 };
const north = (km: number): LatLng => ({ lat: 41.9 + km / 111.2, lng: 12.5 });
const day = [0, 1, 2, 3].map((km) => ({ location: north(km) }));
const leg = (modes: TravelMode[] = ['walk']): LegQuery => ({
  origin: { location: home },
  destination: { location: north(2) },
  modes,
});
const summary = (legs: TransportOption[][] | undefined) =>
  legs?.map((options) => options.map((o) => `${o.id}:${o.source}`));

const answer = (source: TransportOption['source'], mode: TravelMode): TransportOption => ({
  id: mode,
  mode,
  label: mode,
  durationMinutes: 5,
  source,
});

/** Answers every pair and mode as `source`, except for what `fails` throws on. */
function fake(
  id: 'osrm' | 'valhalla' | 'google',
  opts: { fails?: (q: ChainQuery) => unknown; extra?: Partial<ChainedProvider> } = {},
) {
  const computeChain = vi.fn(async (q: ChainQuery) => {
    const error = opts.fails?.(q);
    if (error) throw error as Error;
    return q.points.slice(1).map(() => q.modes.map((mode) => answer(id, mode)));
  });
  const computeMatrix = vi.fn(async (q: MatrixQuery) => {
    const error = opts.fails?.({ points: q.points, modes: [q.mode] });
    if (error) throw error as Error;
    return {
      durationsMinutes: [
        [0, 7],
        [7, 0],
      ],
    };
  });
  const provider: ChainedProvider = {
    id,
    computeLeg: async (q) =>
      (await computeChain({ points: [q.origin, q.destination], modes: q.modes }))[0] ?? [],
    computeChain,
    computeMatrix,
    attribution: () => `© OpenStreetMap contributors · Routing by ${id}`,
    ...opts.extra,
  };
  return { provider, computeChain, computeMatrix };
}

const down = () => new AppError('timeout', 'slow');
const refused = () => new AppError('upstream_error', 'no', { details: { upstreamStatus: 400 } });

describe('createFallbackRouting', () => {
  const failing: RoutingProvider = {
    id: 'osrm',
    computeLeg: () => Promise.reject(new Error('down')),
    computeMatrix: () => Promise.reject(new Error('down')),
  };
  const empty: RoutingProvider = {
    id: 'valhalla',
    computeLeg: () => Promise.resolve([]),
    computeMatrix: () => Promise.resolve({ durationsMinutes: [[0, null]], distancesMeters: [[0, null]] }),
  };

  it('falls through errors and empty answers', async () => {
    const routing = createFallbackRouting([failing, empty, createEstimateRouting()]);
    expect(routing.id).toBe('osrm');
    expect((await routing.computeLeg(leg()))[0]?.source).toBe('estimate');
    const matrix = await routing.computeMatrix({
      points: [{ location: home }, { location: north(2) }],
      mode: 'walk',
    });
    expect(matrix.durationsMinutes[0]?.[1]).toBeGreaterThan(0);
    // the figures are named for who computed them, not for the head of the chain
    expect(matrix.provider).toBe('estimate');
    expect('computeChain' in routing).toBe(false);
  });

  it('throws only when no provider answered at all', async () => {
    await expect(createFallbackRouting([failing]).computeLeg(leg())).rejects.toThrow('down');
    await expect(createFallbackRouting([failing, empty]).computeLeg(leg())).resolves.toEqual([]);
  });

  it('keeps a batched provider and fills only its gaps from the next one', async () => {
    const computeChain = vi.fn(() => Promise.resolve([[], estimateOptions(home, north(1), ['walk'])]));
    const next = vi.fn((q: LegQuery) => createEstimateRouting().computeLeg(q));
    const routing = createFallbackRouting([
      { ...failing, id: 'google', computeChain },
      { ...createEstimateRouting(), computeLeg: next },
    ]);
    const legs = await routing.computeChain?.({ points: day.slice(0, 3), modes: ['walk'] });
    expect(legs?.map((options) => options.length)).toEqual([1, 1]);
    expect(computeChain).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('falls back per mode, in the requested order, with one option per mode', async () => {
    const osrm = fake('osrm', { fails: (q) => q.modes[0] === 'drive' && down() });
    const valhalla = fake('valhalla');
    const routing = createFallbackRouting([
      { ...osrm.provider, modes: ['walk', 'bicycle', 'drive'] },
      { ...valhalla.provider, modes: ['walk', 'bicycle', 'drive'] },
      createEstimateRouting(),
    ]);
    const legs = await routing.computeChain?.({ points: day, modes: ['walk', 'transit', 'drive', 'walk'] });
    expect(summary(legs)).toEqual(
      Array.from({ length: 3 }, () => ['walk:osrm', 'transit:estimate', 'drive:valhalla']),
    );
    // neither router is asked about public transport, and valhalla only about what was missing
    expect(osrm.computeChain.mock.calls.map(([q]) => q.modes)).toEqual([['walk'], ['drive']]);
    expect(valhalla.computeChain.mock.calls.map(([q]) => q.modes)).toEqual([['drive']]);
    expect(valhalla.computeChain.mock.calls[0]?.[0].points).toHaveLength(4);
  });

  it('asks a joint provider for all modes at once and keeps the taxi with the drive', async () => {
    const google = fake('google', { extra: { jointModes: true } });
    google.computeChain.mockImplementationOnce(async () => [
      [{ ...answer('google', 'drive'), id: 'taxi', mode: 'taxi' }, answer('google', 'drive')],
      [],
    ]);
    const routing = createFallbackRouting([google.provider, createEstimateRouting()]);
    const legs = await routing.computeChain?.({ points: day.slice(0, 3), modes: ['drive', 'walk'] });
    expect(google.computeChain).toHaveBeenCalledTimes(1);
    expect(summary(legs)).toEqual([
      ['drive:google', 'taxi:google', 'walk:estimate'],
      ['drive:estimate', 'taxi:estimate', 'walk:estimate'],
    ]);
  });

  it('asks the next provider only for the stretch that is missing, with its departure times', async () => {
    const first = fake('osrm');
    first.computeChain.mockImplementationOnce(async () => [
      [answer('osrm', 'walk')],
      [],
      [answer('osrm', 'walk')],
    ]);
    const second = fake('valhalla');
    const routing = createFallbackRouting([first.provider, second.provider]);
    await routing.computeChain?.({ points: day, modes: ['walk'], departureTimes: ['a', 'b', 'c'] });
    const asked = second.computeChain.mock.calls[0]?.[0];
    expect(asked?.points).toEqual(day.slice(1, 3));
    expect([asked?.departureTime, asked?.departureTimes]).toEqual(['b', ['b']]);
  });

  describe('when a router finds no way', () => {
    /** Looks for every mode, and finds the ones in `found` only. */
    const router = (id: 'osrm' | 'valhalla', found: TravelMode[]): ChainedProvider => ({
      ...fake(id).provider,
      modes: ['walk', 'bicycle', 'drive'],
      routeLegs: async (q) => [
        {
          options: q.modes.filter((mode) => found.includes(mode)).map((mode) => answer(id, mode)),
          unreachable: q.modes.filter((mode) => !found.includes(mode)),
        },
      ],
    });
    const optionsOf = async (routers: ChainedProvider[], modes: TravelMode[]) => {
      const routing = createFallbackRouting([...routers, createEstimateRouting()]);
      return summary([await routing.computeLeg(leg(modes))])?.[0];
    };

    it('does not make one up', async () => {
      const [osrm, valhalla] = [router('osrm', ['walk']), router('valhalla', [])];
      await expect(optionsOf([osrm, valhalla], ['walk', 'transit', 'drive'])).resolves.toEqual([
        'walk:osrm',
        'transit:estimate',
      ]);
    });

    it('does not ask the next one, which reads the same map', async () => {
      const valhalla = router('valhalla', ['drive']);
      const asked = vi.spyOn(valhalla, 'routeLegs');
      await expect(optionsOf([router('osrm', ['walk']), valhalla], ['walk', 'drive'])).resolves.toEqual([
        'walk:osrm',
      ]);
      expect(asked).not.toHaveBeenCalled();
    });

    it('estimates all the same rather than leave a pair without an answer', async () => {
      await expect(optionsOf([router('osrm', [])], ['walk', 'drive'])).resolves.toEqual([
        'walk:estimate',
        'drive:estimate',
        'taxi:estimate',
      ]);
    });
  });

  it('lists each credit once', () => {
    const routing = createFallbackRouting([
      fake('osrm').provider,
      fake('valhalla').provider,
      createEstimateRouting(),
    ]);
    expect(routing.attribution?.()).toBe(
      '© OpenStreetMap contributors · Routing by osrm · Routing by valhalla',
    );
    expect(createFallbackRouting([createEstimateRouting()]).attribution?.()).toBeUndefined();
  });

  it('stops at once when the request is cancelled', async () => {
    const controller = new AbortController();
    const first = fake('osrm', {
      fails: () => {
        controller.abort();
        return down();
      },
    });
    const second = fake('valhalla');
    const routing = createFallbackRouting([first.provider, second.provider]);
    await expect(routing.computeLeg({ ...leg(), signal: controller.signal })).rejects.toMatchObject({
      code: 'aborted',
    });
    expect(second.computeChain).not.toHaveBeenCalled();
    // cancelling says nothing about the provider
    await routing.computeLeg(leg());
    expect(first.computeChain).toHaveBeenCalledTimes(2);
  });
});

describe('the time for the routers', () => {
  beforeEach(fakeClock);
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Answers for `mode`, and has nothing to say about the others until it is stopped. */
  function slowBut(mode: TravelMode) {
    const { provider } = fake('osrm');
    const stopped = (signal: AbortSignal | undefined) =>
      new Promise<never>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(abortedError()));
      });
    const router: ChainedProvider = {
      ...provider,
      modes: ['walk', 'bicycle', 'drive'],
      computeChain: (q) => (q.modes[0] === mode ? provider.computeChain!(q) : stopped(q.signal)),
      computeMatrix: (q) => stopped(q.signal),
    };
    return router;
  }

  it('is over before the planner gives up on the day, with what was found', async () => {
    const valhalla = fake('valhalla');
    const routing = createFallbackRouting([slowBut('walk'), valhalla.provider, createEstimateRouting()]);
    const started = Date.now();
    const legs = await settle(routing.computeChain!({ points: day, modes: ['walk', 'drive'] }));
    expect(summary(legs)?.[0]).toEqual(['walk:osrm', 'drive:estimate', 'taxi:estimate']);
    expect(Date.now() - started).toBeLessThan(11_000);
    // no time is left for another one
    expect(valhalla.computeChain).not.toHaveBeenCalled();
  });

  it('holds for a matrix as well', async () => {
    const routing = createFallbackRouting([slowBut('walk'), createEstimateRouting()]);
    const started = Date.now();
    const points = [{ location: home }, { location: north(2) }];
    const matrix = await settle(routing.computeMatrix({ points, mode: 'walk' }));
    expect(matrix.provider).toBe('estimate');
    expect(Date.now() - started).toBeLessThan(11_000);
  });

  it('is not what a cancelled request gets', async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 1_000);
    const routing = createFallbackRouting([slowBut('walk'), createEstimateRouting()]);
    await expect(
      settle(routing.computeLeg({ ...leg(['drive']), signal: stop.signal })),
    ).rejects.toMatchObject({ code: 'aborted' });
  });
});

describe('circuit breaker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('leaves a failing provider alone for a minute, then tries it again', async () => {
    let broken = true;
    const osrm = fake('osrm', { fails: () => broken && down() });
    const routing = createFallbackRouting([osrm.provider, createEstimateRouting()]);

    expect((await routing.computeLeg(leg()))[0]?.source).toBe('estimate');
    vi.advanceTimersByTime(59_000);
    expect((await routing.computeLeg(leg()))[0]?.source).toBe('estimate');
    expect(osrm.computeChain).toHaveBeenCalledTimes(1);

    broken = false;
    vi.advanceTimersByTime(1_000);
    expect((await routing.computeLeg(leg()))[0]?.source).toBe('osrm');
    expect(osrm.computeChain).toHaveBeenCalledTimes(2);
  });

  it('rests only the mode that failed, for chains and matrices alike', async () => {
    const osrm = fake('osrm', { fails: (q) => q.modes[0] === 'drive' && down() });
    const routing = createFallbackRouting([osrm.provider, createEstimateRouting()]);
    const points = [{ location: home }, { location: north(2) }];

    await routing.computeMatrix({ points, mode: 'drive' });
    await routing.computeLeg(leg(['drive']));
    expect(osrm.computeChain).not.toHaveBeenCalled();
    expect((await routing.computeLeg(leg(['walk'])))[0]?.source).toBe('osrm');
    await expect(routing.computeMatrix({ points, mode: 'walk' })).resolves.toMatchObject({
      durationsMinutes: [
        [0, 7],
        [7, 0],
      ],
    });
    expect(osrm.computeMatrix).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a refused request', refused],
    ['our own full queue', () => new RouterBusyError()],
  ])('does not rest a provider for %s', async (_name, error) => {
    const osrm = fake('osrm', { fails: () => error() });
    const routing = createFallbackRouting([osrm.provider, createEstimateRouting()]);
    await routing.computeLeg(leg());
    await routing.computeLeg(leg());
    expect(osrm.computeChain).toHaveBeenCalledTimes(2);
  });

  it('always tries the last provider, which has nobody to stand in for it', async () => {
    const only = fake('osrm', { fails: down });
    const routing = createFallbackRouting([only.provider]);
    await expect(routing.computeLeg(leg())).rejects.toMatchObject({ code: 'timeout' });
    await expect(routing.computeLeg(leg())).rejects.toMatchObject({ code: 'timeout' });
    expect(only.computeChain).toHaveBeenCalledTimes(2);
  });
});
