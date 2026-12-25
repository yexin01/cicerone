/** Ticketmaster Discovery API (`TICKETMASTER_API_KEY`). Not implemented yet. */
import type { EventsProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { unavailable } from '../unavailable.ts';

export function createTicketmasterEvents(_ctx: ProviderContext): EventsProvider {
  return {
    id: 'ticketmaster',
    search: () => unavailable('events'),
    attribution: () => 'Events by Ticketmaster',
  };
}
