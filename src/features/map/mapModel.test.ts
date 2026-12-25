import { describe, expect, it } from 'vitest';
import { sampleItinerary } from '../../test/msw/fixtures.ts';
import { mapModel } from './mapModel.ts';

describe('mapModel', () => {
  it('numbers pins per day and can show one day', () => {
    const all = mapModel(sampleItinerary(), null, { withholdGoogle: false });
    expect(all.pins.map((p) => p.name)).toEqual([
      'Day 1, stop 1: Duomo',
      'Day 1, stop 2: Trattoria Mario',
      'Day 1, stop 3: Uffizi',
      'Day 2, stop 1: Boboli Gardens',
      'Day 2, stop 2: Gelateria',
    ]);
    expect(all.lines.map((l) => l.dayNumber)).toEqual([1, 2]);
    expect(mapModel(sampleItinerary(), 2, { withholdGoogle: false }).pins).toHaveLength(2);
  });

  it('keeps Google coordinates off a map that is not Google’s', () => {
    const trip = sampleItinerary();
    const first = trip.days[0]?.activities[0];
    if (first) first.place = { provider: 'google', id: 'ChIJ1' };
    const open = mapModel(trip, 1, { withholdGoogle: true });
    expect(open.pins.map((p) => p.title)).toEqual(['Trattoria Mario', 'Uffizi']);
    expect(open.withheld).toBe(1);
    // The number on a pin stays the number in the list.
    expect(open.pins[0]?.number).toBe(2);
    expect(mapModel(trip, 1, { withholdGoogle: false }).pins).toHaveLength(3);
  });
});
