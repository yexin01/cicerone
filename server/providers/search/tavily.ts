/** Tavily web search (`TAVILY_API_KEY`). Not implemented yet. */
import type { WebSearchProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { unavailable } from '../unavailable.ts';

export function createTavilySearch(_ctx: ProviderContext): WebSearchProvider {
  return { id: 'tavily', search: () => unavailable('search') };
}
