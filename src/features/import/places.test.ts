import { describe, expect, it } from 'vitest';
import { applyOps } from '../../../shared/engine/ops.ts';
import type { ExtractedPlace, WishlistItem } from '../../../shared/schemas.ts';
import { sampleItinerary } from '../../test/msw/fixtures.ts';
import { activityFor, bestDayFor, planStops, reviewRows, withMatch } from './places.ts';

const trip = sampleItinerary();
const item: WishlistItem = {
  id: 'imp-1',
  content: 'https://blog.example/florence',
  type: 'url',
  source: { siteName: 'Blog', url: 'https://blog.example/florence' },
  places: [
    { name: 'Duomo' },
    { name: 'Forte di Belvedere', location: { lat: 43.7634, lng: 11.2539 } },
    { name: 'Mercato Centrale', category: 'food' },
  ],
};
const noEdits = { choices: {}, fixed: {} };

describe('reviewRows', () => {
  it('leaves what the plan or the wishlist already has unticked', () => {
    const saved = sampleItinerary({
      wishlist: [{ id: 'w', content: 'x', type: 'text', places: [{ name: 'mercato centrale' }] }],
    });
    const rows = reviewRows(item, noEdits, saved);
    expect(rows.map((row) => [row.chosen, row.already?.kind])).toEqual([
      [false, 'planned'],
      [true, undefined],
      [false, 'saved'],
    ]);
    // the traveler may still tick them, and what was unticked stays unticked against another trip
    const edits = { choices: { 0: true, 1: false }, fixed: {} };
    expect(reviewRows(item, edits, saved).map((row) => row.chosen)).toEqual([true, false, false]);
    expect(reviewRows(item, edits).map((row) => row.chosen)).toEqual([true, false, true]);
  });
});

describe('places of another journey', () => {
  const at = (lat: number, lng: number) => ({ lat, lng });
  const favorites: WishlistItem = {
    id: 'imp-2',
    content: 'x',
    type: 'text',
    places: [
      { name: 'Ramen counter', location: at(35.68, 139.76) },
      { name: 'Siena cathedral', location: at(43.3177, 11.3289) },
      { name: 'Bar in Kyoto', around: at(35.01, 135.77) },
      { name: 'Somewhere' },
      { name: 'Prado', place: { provider: 'osm', id: 'p', name: 'Prado', location: at(40.41, -3.69) } },
    ],
  };
  const far = (rows: ReturnType<typeof reviewRows>) => rows.map((row) => row.far);

  it('start unticked in a trip that goes nowhere near them', () => {
    const rows = reviewRows(favorites, noEdits, trip);
    expect(far(rows)).toEqual([true, false, true, false, true]);
    expect(rows.map((row) => row.chosen)).toEqual([false, true, false, true, false]);
    // and can still be ticked
    expect(reviewRows(favorites, { choices: { 0: true }, fixed: {} }, trip)[0]?.chosen).toBe(true);
  });

  it('are not judged without a trip, or against one that has no spot on the map', () => {
    expect(far(reviewRows(favorites, noEdits))).not.toContain(true);
    const blank = sampleItinerary({ days: trip.days.map((day) => ({ ...day, activities: [] })) });
    expect(far(reviewRows(favorites, noEdits, blank))).not.toContain(true);
  });
});

describe('matching by hand', () => {
  it('keeps the source’s name for a Google place', () => {
    const matched = withMatch(
      { name: 'the little fort', location: { lat: 1, lng: 2 } },
      { provider: 'google', id: 'ChIJ9', name: 'Forte di Belvedere', address: 'Via di San Leonardo' },
    );
    expect(matched).toEqual({
      name: 'the little fort',
      place: { provider: 'google', id: 'ChIJ9', name: 'the little fort' },
    });
  });
});

describe('into the plan', () => {
  const google: ExtractedPlace = {
    name: 'gelato place',
    category: 'food',
    note: 'Pistachio',
    place: {
      provider: 'google',
      id: 'ChIJ1',
      name: 'Google Name',
      address: 'Google Address',
      location: { lat: 43.767, lng: 11.25 },
    },
  };

  it('copies no Google name or address into a stop, and credits the source', () => {
    const activity = activityFor(google, item);
    expect(activity).toEqual({
      title: 'gelato place',
      type: 'food',
      durationMinutes: 75,
      description: 'Pistachio',
      place: { provider: 'google', id: 'ChIJ1' },
      coordinates: { lat: 43.767, lng: 11.25 },
      links: [{ kind: 'info', label: 'Blog', url: 'https://blog.example/florence' }],
    });
    expect(JSON.stringify(activity)).not.toMatch(/Google (Name|Address)/);
  });

  it('links only to web pages', () => {
    const unsafe = { ...item, content: 'javascript:x', source: { url: 'javascript:alert(1)' } };
    expect(activityFor(google, unsafe)).not.toHaveProperty('links');
  });

  it('picks the day whose stops are nearest, else the emptiest', () => {
    // next to the Boboli Gardens, which are on day 2
    expect(bestDayFor(trip, { name: 'x', location: { lat: 43.7626, lng: 11.2485 } })).toBe(2);
    expect(bestDayFor(trip, { name: 'x', location: { lat: 43.7731, lng: 11.2561 } })).toBe(1);
    expect(bestDayFor(trip, { name: 'x' })).toBe(2);
  });

  it('produces operations the engine applies, each in the day it chose', () => {
    const { ops, days } = planStops(trip, item.places!.slice(1), item, 'best');
    expect(ops.map((op) => op.op)).toEqual(['add_activity', 'add_activity']);
    const result = applyOps(trip, ops);
    expect(result.errors).toEqual([]);
    expect(result.applied).toBe(2);
    expect(days.length).toBeGreaterThan(0);
    const fort = result.itinerary.days
      .flatMap((day) => day.activities)
      .find((a) => a.title === 'Forte di Belvedere');
    expect(fort?.coordinates).toEqual({ lat: 43.7634, lng: 11.2539 });
  });

  it('puts everything on the day asked for', () => {
    const { ops, days } = planStops(trip, item.places!, item, 1);
    expect(days).toEqual([1]);
    expect(ops).toHaveLength(3);
  });
});
