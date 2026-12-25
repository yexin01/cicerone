import type { WebFetcher } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { createPageFetcher } from './fetcher.ts';
import { createMockWebFetcher } from './mock.ts';

export function createWebFetcher(ctx: ProviderContext): WebFetcher {
  return ctx.env.mock ? createMockWebFetcher(ctx) : createPageFetcher(ctx);
}
