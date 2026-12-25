/** Demo routing: the estimator, labelled as mock data. */
import type { RoutingProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { createEstimateRouting } from './estimate.ts';

export function createMockRouting(_ctx?: ProviderContext): RoutingProvider {
  const estimate = createEstimateRouting();
  return {
    id: 'mock',
    computeLeg: async (q) => (await estimate.computeLeg(q)).map((option) => ({ ...option, source: 'mock' })),
    computeMatrix: (q) => estimate.computeMatrix(q),
    attribution: () => 'Demo travel times',
  };
}
