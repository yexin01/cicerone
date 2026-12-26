import { describe, expect, it } from 'vitest';
import type { TripLogistics } from '../../../shared/schemas.ts';
import { sampleItinerary } from '../../test/msw/fixtures.ts';
import { whyLeftFree } from './leftFree.ts';

const BEFORE = { date: '2026-05-01', time: '12:00' };

/** The sample trip (May 4 and 5) with other journeys, and what it says about one of its days. */
function why(
  dayNumber: number,
  now = BEFORE,
  journeys: Partial<Record<'arrival' | 'departure', string>> = {},
) {
  const trip = sampleItinerary();
  const travel = (key: 'arrival' | 'departure'): TripLogistics['arrival'] => ({
    type: 'flight',
    location: '',
    time: journeys[key] ?? '',
  });
  trip.logistics = { ...trip.logistics, arrival: travel('arrival'), departure: travel('departure') };
  return whyLeftFree(trip, trip.days[dayNumber - 1]!, now);
}

describe('whyLeftFree', () => {
  it('leaves nothing to say about a day that can be planned', () => {
    expect(why(1)).toBeNull();
    // Dinner is still possible, and it is the day of the journey that counts, not the others.
    expect(why(1, BEFORE, { arrival: '19:30' })).toBeNull();
    expect(why(2, BEFORE, { arrival: '22:30' })).toBeNull();
    expect(why(1, BEFORE, { departure: '08:00' })).toBeNull();
    expect(why(1, { date: '2026-05-04', time: '20:30' })).toBeNull();
  });

  it('names the journey that takes the day', () => {
    expect(why(1, BEFORE, { arrival: '22:30' })).toBe('Nothing planned: you arrive at 22:30.');
    expect(why(2, BEFORE, { departure: '08:00' })).toBe('Nothing planned: you leave at 08:00.');
  });

  it('knows when a day is over, or nearly', () => {
    expect(why(1, { date: '2026-05-04', time: '21:30' })).toBe('Nothing planned for the rest of today.');
    expect(why(1, { date: '2026-05-05', time: '08:00' })).toBe('Nothing was planned for this day.');
  });
});
