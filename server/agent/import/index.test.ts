/** Behaviour of the foundation import agent in demo mode. Whoever replaces it owns this file. */
import { describe, expect, it } from 'vitest';
import { createTestDeps } from '../../testing.ts';
import { importBooking, importFromText, importFromUrl } from './index.ts';

const deps = createTestDeps();
const signal = new AbortController().signal;

describe('import agent', () => {
  it('matches the places it finds', async () => {
    const { item } = await importFromText(deps, { text: 'Colosseum and the Pantheon' }, signal);
    expect(item.places?.map((p) => p.place?.id)).toEqual(['mock-rome-colosseum', 'mock-rome-pantheon']);
  });

  it('refuses a private address', async () => {
    await expect(importFromUrl(deps, { url: 'http://127.0.0.1/admin' }, signal)).rejects.toMatchObject({
      code: 'blocked_url',
    });
  });

  it('reads a booking', async () => {
    const text = 'Flight AZ 611 JFK -> FCO 2027-04-05 17:30 08:10. 2 passengers. Hotel Aurora Roma';
    await expect(importBooking(deps, { text }, signal)).resolves.toMatchObject({
      kind: 'mixed',
      destination: 'Rome',
      startDate: '2027-04-05',
      travelers: 2,
      logistics: {
        arrival: { reference: 'AZ 611', time: '08:10' },
        accommodation: { name: 'Hotel Aurora Roma' },
      },
    });
  });
});
