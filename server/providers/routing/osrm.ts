/** OSRM public or self-hosted router (`OSRM_URL`). Not implemented yet. */
import type { RoutingProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { unavailable } from '../unavailable.ts';

export function createOsrmRouting(_ctx: ProviderContext): RoutingProvider {
  return {
    id: 'osrm',
    computeLeg: () => unavailable('routing'),
    computeMatrix: () => unavailable('routing'),
    attribution: () => '© OpenStreetMap contributors',
  };
}
