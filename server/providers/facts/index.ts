import type { FactsProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { createMockFacts } from './mock.ts';
import { createOpenFacts } from './open.ts';

export function createFactsProvider(ctx: ProviderContext): FactsProvider {
  return ctx.env.mock ? createMockFacts(ctx) : createOpenFacts(ctx);
}
