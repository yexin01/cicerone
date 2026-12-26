import { describe, expect, it } from 'vitest';
import type { Activity } from '../../../shared/schemas.ts';
import { sampleItinerary } from '../../test/msw/fixtures.ts';
import { dayStops } from './dayModel.ts';
import { travelTo } from './leave.ts';

/** From the Duomo to lunch, on the first day. */
function travel(here?: { lat: number; lng: number }, leg?: Activity['leg']) {
  const itinerary = sampleItinerary();
  const day = itinerary.days[0]!;
  day.activities[0] = { ...day.activities[0]!, leg };
  const stops = dayStops(day, 10 * 60, new Set());
  return travelTo({ stops, next: stops[1]!, itinerary, here });
}

const walk = {
  options: [{ id: 'w', mode: 'walk' as const, label: 'Walk', durationMinutes: 12, source: 'osrm' as const }],
  selectedOptionId: 'w',
};

describe('travelTo', () => {
  it('starts from the traveler when they are near, and from the plan when they are not', () => {
    expect(travel({ lat: 43.769, lng: 11.2558 }, walk)).toMatchObject({ from: 'here', estimated: true });
    expect(travel({ lat: 43.7762, lng: 11.2547 }, walk)).toMatchObject({ from: 'here', minutes: 0 });
    // Still at home in London: nobody sets off for lunch in Florence on foot or by bus.
    expect(travel({ lat: 51.5, lng: -0.12 }, walk)).toMatchObject({ from: 'previous', minutes: 12 });
  });

  it('supposes no car nobody spoke of', () => {
    const acrossTown = { lat: 43.8, lng: 11.2547 };
    expect(travel(acrossTown, walk)).toMatchObject({ from: 'here', mode: 'transit' });
  });
});
