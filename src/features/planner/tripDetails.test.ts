import { describe, expect, it } from 'vitest';
import { applyOps } from '../../../shared/engine/ops.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { sampleItinerary } from '../../test/msw/fixtures.ts';
import { changesTo, consequences, datesProblem, detailsOf, type TripDetails } from './tripDetails.ts';

const trip = sampleItinerary();
const before = detailsOf(trip);
const after = (patch: Partial<TripDetails>): TripDetails => ({ ...before, ...patch });
const pinned = (patch: Partial<Itinerary['days'][number]['activities'][number]>): Itinerary => ({
  ...trip,
  days: trip.days.map((day) =>
    day.dayNumber === 2
      ? { ...day, activities: day.activities.map((a) => (a.id === 'boboli' ? { ...a, ...patch } : a)) }
      : day,
  ),
});

describe('changesTo', () => {
  it('is nothing for a form that was only looked at', () => {
    expect(changesTo(trip, before, detailsOf(trip))).toBeNull();
    // the form shows one traveler where the trip does not say
    const unsaid = { ...trip };
    delete unsaid.travelers;
    expect(changesTo(unsaid, detailsOf(unsaid), detailsOf(unsaid))).toBeNull();
  });

  it('names only what was changed', () => {
    expect(changesTo(trip, before, after({ days: 3 }))).toEqual({ durationDays: 3 });
    expect(changesTo(trip, before, after({ startDate: '2026-06-01', travelers: 4 }))).toEqual({
      startDate: '2026-06-01',
      travelers: 4,
    });
  });

  it('keeps a title that counts the days right', () => {
    const titled = (title: string, days: number) =>
      changesTo({ ...trip, title }, before, after({ days }))?.title;
    expect(titled('2 days in Florence', 3)).toBe('3 days in Florence');
    expect(titled('2 days in Florence', 1)).toBe('1 day in Florence');
    expect(titled('7 days to remember', 3)).toBeUndefined();
    expect(titled('Florence in 2 days', 3)).toBeUndefined();
  });

  it('leaves alone what changed in the trip while the form was open', () => {
    const { itinerary: meanwhile } = applyOps(trip, [
      {
        op: 'update_trip',
        patch: {
          durationDays: 5,
          logistics: { ...trip.logistics, accommodation: { name: 'Hotel Nuovo', address: 'Via Nuova 3' } },
        },
      },
    ]);
    const patch = changesTo(meanwhile, before, after({ departure: { ...before.departure, time: '21:15' } }));
    expect(patch).toEqual({
      logistics: {
        ...meanwhile.logistics,
        departure: { type: 'train', location: 'Firenze SMN', time: '21:15' },
      },
    });
  });

  it('forgets the position of a stay that was renamed, and a stay that was cleared', () => {
    const place = { provider: 'osm', id: 'N1' } as const;
    const located: Itinerary = {
      ...trip,
      logistics: {
        ...trip.logistics,
        accommodation: { name: 'Hotel Arno', address: '', coordinates: { lat: 43.7, lng: 11.2 }, place },
      },
    };
    const from = detailsOf(located);
    const stay = (name: string) =>
      changesTo(located, from, { ...from, stay: { booked: true, name, address: '' } })?.logistics
        ?.accommodation;
    expect(stay('Hotel Nuovo')).toEqual({ name: 'Hotel Nuovo', address: '' });
    expect(stay(' ')).toEqual({ name: '', address: '' });
  });
});

describe('consequences', () => {
  it('says nothing while the plan stays as it is', () => {
    expect(consequences(trip, before, after({ travelers: 5 }))).toEqual([]);
  });

  it('names the days and stops that go', () => {
    expect(consequences(trip, before, after({ days: 1 }))).toEqual(['Day 2 will be removed with 2 stops.']);
    expect(consequences(pinned({ isMandatory: true }), before, after({ days: 1 }))).toEqual([
      'Day 2 will be removed with 2 stops, 1 of them locked or a must-do.',
    ]);
  });

  it('says what was paid for the stops that go', () => {
    expect(consequences(pinned({ actualCost: 24 }), before, after({ days: 1 }))).toEqual([
      'Day 2 will be removed with 2 stops.',
      '€24 you recorded as paid for them will no longer be counted.',
    ]);
  });

  it('says that new days are empty', () => {
    expect(consequences(trip, before, after({ days: 3 }))[0]).toMatch(
      /^Day 3 will be added at the end, empty\./,
    );
    expect(consequences(trip, before, after({ days: 6 }))[0]).toMatch(/^Days 3 to 6 will be added/);
  });

  it('points out bookings that move to other dates, not those that go', () => {
    const moved = after({ startDate: '2026-06-01' });
    expect(consequences(trip, before, moved)).toEqual([
      'Every stop keeps its day and time and moves to the new dates.',
    ]);
    const booked = pinned({ isLocked: true });
    expect(consequences(booked, before, moved)[0]).toMatch(/includes 1 locked stop: check your bookings\.$/);
    expect(consequences(booked, before, { ...moved, days: 1 })).toEqual([
      'Day 2 will be removed with 2 stops, 1 of them locked or a must-do.',
      'Every stop keeps its day and time and moves to the new dates.',
    ]);
  });
});

it('needs a real first day', () => {
  expect(datesProblem(before)).toBeUndefined();
  for (const startDate of ['', '2026-02-30']) expect(datesProblem(after({ startDate }))).toBeDefined();
});
