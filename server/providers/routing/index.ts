import { isGoogleMode } from '../../env.ts';
import type { RoutingProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { createFallbackRouting } from './chain.ts';
import { createEstimateRouting } from './estimate.ts';
import { createGoogleRouting } from './google.ts';
import { createMockRouting } from './mock.ts';
import { createOsrmRouting } from './osrm.ts';
import { createValhallaRouting } from './valhalla.ts';

export function createRoutingProvider(ctx: ProviderContext): RoutingProvider {
  if (ctx.env.mock) return createMockRouting(ctx);
  return createFallbackRouting(
    isGoogleMode(ctx.env)
      ? [createGoogleRouting(ctx), createEstimateRouting(ctx)]
      : [createOsrmRouting(ctx), createValhallaRouting(ctx), createEstimateRouting(ctx)],
    { logger: ctx.logger },
  );
}
