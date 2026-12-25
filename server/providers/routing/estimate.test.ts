import { describe, expect, it, vi } from 'vitest';
import type { LatLng, TransportOption, TravelMode } from '../../../shared/schemas.ts';
import type { LegQuery, RoutingProvider } from '../../types.ts';
import { createFallbackRouting } from './chain.ts';
import { createEstimateRouting, estimateOptions, haversineMeters } from './estimate.ts';

const home: LatLng = { lat: 41.9, lng: 12.5 };
const north = (km: number): LatLng => ({ lat: 41.9 + km / 111.2, lng: 12.5 });
const ALL: TravelMode[] = ['walk', 'bicycle', 'transit', 'drive'];
const by = (options: TransportOption[], mode: string) => options.find((o) => o.mode === mode);

describe('estimator', () => {
  it('measures distance with a detour factor', () => {
    expect(haversineMeters(home, north(1))).toBeCloseTo(1000, -1);
    expect(by(estimateOptions(home, north(1), ['walk']), 'walk')?.distanceMeters).toBeCloseTo(1300, -2);
  });

  it('has sane magnitudes', () => {
    const options = estimateOptions(home, north(5), ALL, { travelers: 2 });
    expect(by(options, 'walk')?.durationMinutes).toBeCloseTo(81, -1);
    expect(by(options, 'bicycle')?.durationMinutes).toBeCloseTo(26, -1);
    expect(by(options, 'transit')?.durationMinutes).toBeCloseTo(28, -1);
    expect(by(options, 'drive')?.durationMinutes).toBeCloseTo(20, -1);
    expect(by(options, 'taxi')?.cost).toBeGreaterThan(8);
    expect(by(options, 'taxi')?.cost).toBeLessThan(20);
    expect(options.every((o) => o.source === 'estimate')).toBe(true);
  });

  it('grows with distance', () => {
    let previous = estimateOptions(home, north(1), ALL);
    for (const km of [2, 4, 8, 16]) {
      const next = estimateOptions(home, north(km), ALL);
      for (const option of next) {
        expect(option.durationMinutes).toBeGreaterThan(by(previous, option.mode)?.durationMinutes ?? 0);
      }
      previous = next;
    }
  });

  it('offers transit only beyond 800 metres and handles zero distance', () => {
    expect(by(estimateOptions(home, north(0.5), ALL), 'transit')).toBeUndefined();
    const nowhere = estimateOptions(home, home, ALL);
    expect(nowhere.map((o) => [o.durationMinutes, o.distanceMeters])).toEqual(nowhere.map(() => [0, 0]));
    expect(by(nowhere, 'taxi')).toBeUndefined();
  });

  it('converts fares and omits them for unknown currencies', () => {
    const yen = by(estimateOptions(home, north(3), ['transit'], { currency: 'jpy' }), 'transit');
    expect(yen?.cost).toBeGreaterThan(200);
    expect(
      by(estimateOptions(home, north(3), ['transit'], { currency: 'XAF' }), 'transit'),
    ).not.toHaveProperty('cost');
  });

  it('never throws, even without coordinates, and fills a matrix', async () => {
    const routing = createEstimateRouting();
    await expect(
      routing.computeLeg({ origin: { address: 'a' }, destination: { location: home }, modes: ALL }),
    ).resolves.toEqual([]);
    const matrix = await routing.computeMatrix({
      points: [{ location: home }, { location: north(0.5) }, {}],
      mode: 'transit',
    });
    expect(matrix.durationsMinutes[0]?.[0]).toBe(0);
    expect(matrix.durationsMinutes[0]?.[1]).toBeGreaterThan(0);
    expect(matrix.durationsMinutes[0]?.[2]).toBeNull();
  });
});

describe('createFallbackRouting', () => {
  const query = {
    origin: { location: home },
    destination: { location: north(2) },
    modes: ['walk' as const],
  };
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
    expect((await routing.computeLeg(query))[0]?.source).toBe('estimate');
    const matrix = await routing.computeMatrix({
      points: [{ location: home }, { location: north(2) }],
      mode: 'walk',
    });
    expect(matrix.durationsMinutes[0]?.[1]).toBeGreaterThan(0);
    expect('computeChain' in routing).toBe(false);
  });

  it('throws only when no provider answered at all', async () => {
    await expect(createFallbackRouting([failing]).computeLeg(query)).rejects.toThrow('down');
    await expect(createFallbackRouting([failing, empty]).computeLeg(query)).resolves.toEqual([]);
  });

  it('keeps a batched provider and fills only its gaps from the next one', async () => {
    const computeChain = vi.fn(() => Promise.resolve([[], estimateOptions(home, north(1), ['walk'])]));
    const next = vi.fn((q: LegQuery) => createEstimateRouting().computeLeg(q));
    const routing = createFallbackRouting([
      { ...failing, id: 'google', computeChain },
      { ...createEstimateRouting(), computeLeg: next },
    ]);
    const legs = await routing.computeChain?.({
      points: [home, north(1), north(2)].map((location) => ({ location })),
      modes: ['walk'],
    });
    expect(legs?.map((leg) => leg.length)).toEqual([1, 1]);
    expect(computeChain).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
