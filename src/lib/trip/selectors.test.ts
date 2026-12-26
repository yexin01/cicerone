import { describe, expect, it } from 'vitest';
import { act as stop, trip } from '../../../shared/__fixtures__/builders.ts';
import type { Activity, PlaceProviderId } from '../../../shared/schemas.ts';
import {
  allStops,
  currentAndNextStop,
  dayColorNumber,
  dayForDate,
  destinationNow,
  findStop,
  isTripActiveOn,
  isTripHappeningToday,
  locatedStops,
  nextStop,
  placesOf,
  previousStop,
  stopsForDay,
  tripDateRange,
} from './selectors.ts';

const itinerary = trip(
  [
    [
      stop('a', '09:00'),
      stop('b', '12:00', { coordinates: { lat: 1, lng: 2 } }),
      stop('c', '23:00', { durationMinutes: 120 }),
    ],
    [stop('d', '10:00', { coordinates: { lat: 1, lng: 2 } })],
  ],
  { timeZone: 'Asia/Tokyo' },
);

const ids = (stops: Array<{ activity: { id: string } } | undefined>) => stops.map((s) => s?.activity.id);

describe('stops', () => {
  it('numbers them per day and cycles eight day colours', () => {
    expect(stopsForDay(itinerary, 1).map((s) => [s.activity.id, s.index, s.number, s.color])).toEqual([
      ['a', 0, 1, 1],
      ['b', 1, 2, 1],
      ['c', 2, 3, 1],
    ]);
    expect(stopsForDay(itinerary, 9)).toEqual([]);
    expect(allStops(itinerary)).toHaveLength(4);
    expect([1, 8, 9, 16, 17].map(dayColorNumber)).toEqual([1, 8, 1, 8, 1]);
  });

  it('finds neighbours within the day', () => {
    expect(findStop(itinerary, 'd')?.dayNumber).toBe(2);
    expect(ids([previousStop(itinerary, 'b'), nextStop(itinerary, 'b')])).toEqual(['a', 'c']);
    expect(nextStop(itinerary, 'c')).toBeUndefined();
    expect(previousStop(itinerary, 'a')).toBeUndefined();
    expect(nextStop(itinerary, 'missing')).toBeUndefined();
  });

  it('lists those a map can show, keeping their numbers', () => {
    expect(locatedStops(itinerary).map((s) => [s.activity.id, s.number])).toEqual([
      ['b', 2],
      ['d', 1],
    ]);
    expect(ids(locatedStops(itinerary, 2))).toEqual(['d']);
  });
});

describe('dates and times', () => {
  it('knows the range and the day of a date', () => {
    expect(tripDateRange(itinerary)).toEqual({ start: '2026-05-04', end: '2026-05-05' });
    expect(tripDateRange(trip([]))).toBeNull();
    expect(isTripActiveOn(itinerary, '2026-05-05')).toBe(true);
    expect(isTripActiveOn(itinerary, '2026-05-06')).toBe(false);
    expect(dayForDate(itinerary, '2026-05-05')?.dayNumber).toBe(2);
  });

  it('uses the clock of the destination', () => {
    const now = new Date('2026-05-03T16:30:00Z');
    expect(destinationNow(itinerary, now)).toEqual({ date: '2026-05-04', time: '01:30' });
    expect(isTripHappeningToday(itinerary, now)).toBe(true);
    expect(isTripHappeningToday({ ...itinerary, timeZone: 'America/New_York' }, now)).toBe(false);
  });

  it.each([
    ['2026-05-04', '08:00', undefined, 'a'],
    ['2026-05-04', '09:30', 'a', 'b'],
    ['2026-05-04', '10:00', undefined, 'b'],
    ['2026-05-04', '23:30', 'c', 'd'],
    ['2026-05-05', '00:30', 'c', 'd'],
    ['2026-05-05', '01:00', undefined, 'd'],
    ['2026-05-06', '09:00', undefined, undefined],
  ])('at %s %s', (date, time, current, next) => {
    const found = currentAndNextStop(itinerary, { date, time });
    expect(ids([found.current, found.next])).toEqual([current, next]);
  });
});

describe('a day that runs past midnight', () => {
  const late = trip([
    [stop('dinner', '20:00', { type: 'food' }), stop('bar', '00:30', { type: 'nightlife' })],
    [stop('museum', '10:00')],
  ]);

  it.each([
    ['2026-05-04', '23:00', undefined, 'bar'],
    ['2026-05-05', '00:10', undefined, 'bar'],
    ['2026-05-05', '00:40', 'bar', 'museum'],
  ])('reads the small hours as the evening before: %s %s', (date, time, current, next) => {
    const found = currentAndNextStop(late, { date, time });
    expect(ids([found.current, found.next])).toEqual([current, next]);
  });

  it('still counts as today while the last night out is going', () => {
    const night = trip([late.days[0]!.activities], { timeZone: 'UTC' });
    expect(isTripHappeningToday(night, new Date('2026-05-05T00:40:00Z'))).toBe(true);
    expect(isTripHappeningToday(night, new Date('2026-05-05T03:00:00Z'))).toBe(false);
  });
});

describe('placesOf', () => {
  const at = (provider: PlaceProviderId, verification: Activity['verification'] = 'verified') => ({
    type: 'culture' as const,
    verification,
    place: { provider, id: `${provider}:1` },
  });

  it('counts only the stops that are places to go to', () => {
    const plan = trip([
      [
        stop('flight', '08:00', { type: 'logistics' }),
        stop('museum', '10:00', at('osm')),
        stop('call', '12:00', { type: 'blocked' }),
        stop('mine', '13:00', { type: 'custom' }),
        stop('friend', '14:00', { ...at('osm'), type: 'custom' }),
        stop('park', '15:00', { type: 'nature' }),
        stop('square', '16:00', at('osm', 'ambiguous')),
      ],
    ]);
    expect(placesOf(plan)).toMatchObject({ total: 4, verified: 2, ambiguous: 1, sources: ['OpenStreetMap'] });
    expect(placesOf(trip([[]]))).toMatchObject({ total: 0, verified: 0, sample: false });
  });

  it('knows when every match is one of the demo’s made-up places', () => {
    const from = (...providers: PlaceProviderId[]) =>
      trip([providers.map((provider, i) => stop(`s${i}`, `1${i}:00`, at(provider)))]);
    expect(placesOf(from('mock', 'mock'))).toMatchObject({ sample: true, sources: ['demo data'] });
    expect(placesOf(from('osm'))).toMatchObject({ sample: false });
    expect(placesOf(from('mock', 'osm'))).toMatchObject({ sample: false });
  });
});
