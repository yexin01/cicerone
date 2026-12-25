import { describe, expect, it, vi } from 'vitest';
import { createEstimateRouting } from '../providers/routing/estimate.ts';
import type { ChainQuery, LegQuery, RoutingProvider } from '../types.ts';
import { computeLegChain } from './routing.ts';

const query: ChainQuery = {
  points: [0, 1, 2, 3, 4].map((i) => ({ location: { lat: 41.9 + i / 100, lng: 12.5 } })),
  modes: ['walk'],
};

function provider(extra: Partial<RoutingProvider> = {}): RoutingProvider {
  const estimate = createEstimateRouting();
  return { ...estimate, ...extra };
}

describe('computeLegChain', () => {
  it('uses the batched call of a provider that has one', async () => {
    const computeLeg = vi.fn((q: LegQuery) => createEstimateRouting().computeLeg(q));
    const legs = [[], [], [], []];
    const computeChain = vi.fn(() => Promise.resolve(legs));
    await expect(computeLegChain(provider({ computeLeg, computeChain }), query)).resolves.toBe(legs);
    expect(computeLeg).not.toHaveBeenCalled();
  });

  it('falls back to single legs when the batched call fails', async () => {
    const computeChain = () => Promise.reject(new Error('down'));
    const legs = await computeLegChain(provider({ computeChain }), query);
    expect(legs.map((options) => options[0]?.mode)).toEqual(['walk', 'walk', 'walk', 'walk']);
  });

  it('runs at most three legs at once and tolerates a failing pair', async () => {
    let active = 0;
    let most = 0;
    const estimate = createEstimateRouting();
    const computeLeg = async (q: LegQuery) => {
      most = Math.max(most, ++active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active--;
      if (q.origin === query.points[1]) throw new Error('no route');
      return estimate.computeLeg(q);
    };
    const legs = await computeLegChain(provider({ computeLeg }), query);
    expect(legs.map((options) => options.length)).toEqual([1, 0, 1, 1]);
    expect(most).toBe(3);
  });

  it('has nothing to do with fewer than two points', async () => {
    await expect(computeLegChain(provider(), { points: [], modes: ['walk'] })).resolves.toEqual([]);
  });

  it('throws when the request was cancelled', async () => {
    await expect(
      computeLegChain(provider(), { ...query, signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ code: 'aborted' });
  });
});
