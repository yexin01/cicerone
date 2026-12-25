/** Brave Search (`BRAVE_SEARCH_API_KEY`). Not implemented yet. */
import type { WebSearchProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { unavailable } from '../unavailable.ts';

export function createBraveSearch(_ctx: ProviderContext): WebSearchProvider {
  return { id: 'brave', search: () => unavailable('search') };
}
