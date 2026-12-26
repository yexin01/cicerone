/** Demo events spread over the requested dates. */
import { addDays } from '../../../shared/engine/time.ts';
import type { EventsProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';

const EVENTS = [
  { offset: 0, name: 'Neighbourhood food market', category: 'food', venue: 'Old town square' },
  { offset: 1, name: 'Open-air jazz evening', category: 'music', venue: 'Riverside gardens' },
  { offset: 3, name: 'Late opening at the city museums', category: 'culture', venue: 'City museums' },
];

export function createMockEvents(_ctx?: ProviderContext): EventsProvider {
  return {
    id: 'mock',
    search({ city, start, end, limit = 10 }) {
      const events = EVENTS.map(({ offset, ...event }) => ({
        ...event,
        date: addDays(start, offset),
        description: `Demo event${city ? ` in ${city}` : ''}; not a real listing.`,
      })).filter((event) => event.date <= end);
      return Promise.resolve(events.slice(0, limit));
    },
    attribution: () => 'Demo events',
  };
}
