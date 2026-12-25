import type { WebSearchProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { createBraveSearch } from './brave.ts';
import { createMockSearch } from './mock.ts';
import { createTavilySearch } from './tavily.ts';

export function createSearchProvider(ctx: ProviderContext): WebSearchProvider | null {
  if (ctx.env.mock) return createMockSearch(ctx);
  if (ctx.env.tavilyApiKey) return createTavilySearch(ctx);
  return ctx.env.braveSearchApiKey ? createBraveSearch(ctx) : null;
}
