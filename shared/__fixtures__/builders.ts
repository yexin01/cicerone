/** Small builders so tests only spell out the fields they are about. */

import type { Activity, DayPlan, Itinerary, TransportOption, TravelLeg } from '../schemas.ts';
import { ItinerarySchema } from '../schemas.ts';
import { addDays } from '../engine/time.ts';

export function act(id: string, time: string, overrides: Partial<Activity> = {}): Activity {
  return {
    id,
    time,
    title: id,
    description: '',
    location: '',
    type: 'culture',
    durationMinutes: 60,
    estimatedCost: 0,
    isLocked: false,
    feedback: 'neutral',
    ...overrides,
  };
}

export function option(
  mode: TransportOption['mode'],
  durationMinutes: number,
  extra: Partial<TransportOption> = {},
): TransportOption {
  return { id: mode, mode, label: mode, durationMinutes, source: 'estimate', ...extra };
}

export function leg(...options: TransportOption[]): TravelLeg {
  return { options };
}

export function day(activities: Activity[], overrides: Partial<DayPlan> = {}): DayPlan {
  return { date: '2026-05-04', dayNumber: 1, activities, ...overrides };
}

/** A trip starting on Monday 2026-05-04, one day per activity list. */
export function trip(days: Activity[][], overrides: Partial<Itinerary> = {}): Itinerary {
  return ItinerarySchema.parse({
    id: 'trip-1',
    destination: 'Florence',
    title: 'Florence',
    currency: 'EUR',
    startDate: '2026-05-04',
    logistics: {
      arrival: { type: 'flight', location: '', time: '' },
      departure: { type: 'flight', location: '', time: '' },
      accommodation: { name: '', address: '' },
    },
    days: days.map((activities, i) => ({ date: addDays('2026-05-04', i), dayNumber: i + 1, activities })),
    ...overrides,
  });
}

/** The same numbers between 0 and 1 for the same seed (mulberry32), for tests that try many cases. */
export function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}
