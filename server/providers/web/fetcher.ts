/** SSRF-safe page fetcher and extractor for links the traveler pastes. Not implemented yet. */
import type { WebFetcher } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { unavailable } from '../unavailable.ts';

export function createPageFetcher(_ctx: ProviderContext): WebFetcher {
  return { fetchPage: () => unavailable('web') };
}
