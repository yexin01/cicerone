/** Request bodies shared by the route tests. */
import type { TripInput } from '../../shared/schemas.ts';
import type { PlanStreamEvent } from '../../shared/api.ts';
import type { Itinerary } from '../../shared/schemas.ts';
import type { createApp } from '../app.ts';
import { postJson, readSSE } from '../testing.ts';

export const tripInput: TripInput = {
  destination: 'Rome',
  startDate: '2027-04-05',
  durationDays: 3,
  travelers: 2,
  currency: 'EUR',
  interests: ['food', 'history'],
  logistics: {
    arrival: { type: 'flight', location: 'FCO', time: '09:00' },
    departure: { type: 'flight', location: 'FCO', time: '18:00' },
    accommodation: { name: 'Hotel Demo', address: 'Via Demo 1' },
  },
};

export async function generated(app: ReturnType<typeof createApp>): Promise<Itinerary> {
  const res = await app.request('/api/trips/generate', postJson({ input: tripInput }));
  const events = await readSSE<PlanStreamEvent>(res);
  const last = events.at(-1);
  if (last?.type !== 'result') throw new Error(`No itinerary: ${JSON.stringify(last)}`);
  return last.itinerary;
}
