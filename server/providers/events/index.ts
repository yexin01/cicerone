import type { EventsProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { createMockEvents } from './mock.ts';
import { createTicketmasterEvents } from './ticketmaster.ts';

export function createEventsProvider(ctx: ProviderContext): EventsProvider | null {
  if (ctx.env.mock) return createMockEvents(ctx);
  return ctx.env.ticketmasterApiKey ? createTicketmasterEvents(ctx) : null;
}
