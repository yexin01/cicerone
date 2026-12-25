import type { GeocodingProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { createMockGeocoding } from './mock.ts';
import { createOpenGeocoding } from './open.ts';

export function createGeocodingProvider(ctx: ProviderContext): GeocodingProvider {
  return ctx.env.mock ? createMockGeocoding(ctx) : createOpenGeocoding(ctx);
}
