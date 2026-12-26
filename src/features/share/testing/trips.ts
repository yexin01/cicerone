/** Trips the sharing tests are about: one full of things its owner may not want to pass on. */

import { unpackSharePayload } from '../../../../shared/share.ts';
import type { Itinerary } from '../../../../shared/schemas.ts';
import { sampleItinerary } from '../../../test/msw/fixtures.ts';

/** Words that must only ever leave the device when their switch is on. */
export const PRIVATE = {
  stay: 'Palazzo Segreto',
  address: 'Via Nascosta 12',
  reference: 'ZX81QP',
  note: 'the spare key is under the third pot',
  brief: 'we are going for our anniversary',
  paid: 987.65,
  budget: 4321,
} as const;

export function privateTrip(overrides: Partial<Itinerary> = {}): Itinerary {
  const trip = sampleItinerary();
  const stop = trip.days[0]?.activities[0];
  if (stop) {
    stop.userNotes = PRIVATE.note;
    stop.actualCost = PRIVATE.paid;
  }
  return {
    ...trip,
    notes: PRIVATE.brief,
    totalBudget: PRIVATE.budget,
    logistics: {
      arrival: { type: 'flight', location: 'FLR', time: '08:00', reference: PRIVATE.reference },
      departure: { type: 'train', location: 'Firenze SMN', time: '18:00' },
      accommodation: { name: PRIVATE.stay, address: PRIVATE.address },
    },
    ...overrides,
  };
}

/** The same two days with the first stop checked against Google, which may not leave in a file. */
export function googleTrip(): Itinerary {
  const trip = sampleItinerary();
  const stop = trip.days[0]?.activities[0];
  if (stop) stop.place = { provider: 'google', id: 'ChIJ-duomo', name: 'Name from Google' };
  return trip;
}

/** What whoever opens a link gets. */
export const decodeLink = (link: string): Promise<Itinerary | null> =>
  unpackSharePayload(link.split('#')[1] ?? '');

/** Text that does not compress, the same on every run. */
export function noise(length: number, seed = 7): string {
  const letters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ ';
  let state = seed;
  let out = '';
  for (let i = 0; i < length; i += 1) {
    state = (state * 48271) % 2147483647;
    out += letters[state % letters.length];
  }
  return out;
}

/** A trip no link can carry. */
export function hugeTrip(): Itinerary {
  const trip = sampleItinerary();
  trip.days.forEach((day, d) =>
    day.activities.forEach((stop, i) => {
      stop.description = noise(60_000, 11 + d * 7 + i);
    }),
  );
  return trip;
}
