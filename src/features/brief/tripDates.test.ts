import { describe, expect, it } from 'vitest';
import { sampleItinerary } from '../../test/msw/fixtures.ts';
import { eventActivity, eventDays, holidayImpacts, plannedOn } from './tripDates.ts';

const trip = sampleItinerary();

describe('holidayImpacts', () => {
  it('maps the holidays inside the trip to the visits they may affect', () => {
    const impacts = holidayImpacts(trip, [
      { date: '2026-05-05', name: 'Second' },
      { date: '2026-05-04', name: 'First', localName: 'First' },
      { date: '2026-05-09', name: 'After the trip' },
      { date: '2026-05-01', name: 'Before the trip' },
    ]);
    expect(impacts).toEqual([
      { date: '2026-05-04', name: 'First', dayNumber: 1, stops: ['Duomo', 'Trattoria Mario', 'Uffizi'] },
      { date: '2026-05-05', name: 'Second', dayNumber: 2, stops: ['Boboli Gardens', 'Gelateria'] },
    ]);
    expect(holidayImpacts(trip, undefined)).toEqual([]);
  });
});

describe('events', () => {
  it('offers the days an event is on, or every day when undated', () => {
    const numbers = (event: Parameters<typeof eventDays>[1]) =>
      eventDays(trip, event).map((d) => d.dayNumber);
    expect(numbers({ name: 'A', date: '2026-05-05' })).toEqual([2]);
    expect(numbers({ name: 'B', date: '2026-05-01', endDate: '2026-05-31' })).toEqual([1, 2]);
    expect(numbers({ name: 'C' })).toEqual([1, 2]);
    expect(numbers({ name: 'D', date: '2026-06-01' })).toEqual([]);
  });

  it('knows when an event is already planned', () => {
    expect(plannedOn(trip, { name: ' uffizi ' })).toBe(1);
    expect(plannedOn(trip, { name: 'Opera' })).toBeUndefined();
  });

  it('does not turn an unsafe address into a link', () => {
    expect(eventActivity({ name: 'X', url: 'javascript:alert(1)' })).not.toHaveProperty('links');
    expect(eventActivity({ name: 'X', category: 'Music' }).type).toBe('nightlife');
    expect(eventActivity({ name: 'X' }).type).toBe('leisure');
  });
});
