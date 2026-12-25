/** Valhalla public or self-hosted router (`VALHALLA_URL`). Not implemented yet. */
import type { RoutingProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { unavailable } from '../unavailable.ts';

export function createValhallaRouting(_ctx: ProviderContext): RoutingProvider {
  return {
    id: 'valhalla',
    computeLeg: () => unavailable('routing'),
    computeMatrix: () => unavailable('routing'),
    attribution: () => '© OpenStreetMap contributors',
  };
}
