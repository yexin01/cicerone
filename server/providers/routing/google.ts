/** Google Routes API. Not implemented yet. */
import type { RoutingProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { unavailable } from '../unavailable.ts';

export function createGoogleRouting(_ctx: ProviderContext): RoutingProvider {
  return {
    id: 'google',
    computeLeg: () => unavailable('routing'),
    computeMatrix: () => unavailable('routing'),
  };
}
