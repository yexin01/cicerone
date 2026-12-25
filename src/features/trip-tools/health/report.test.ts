import { describe, expect, it } from 'vitest';
import type { Itinerary, PlaceProviderId } from '../../../../shared/schemas.ts';
import { sampleItinerary } from '../../../test/msw/fixtures.ts';
import { placesOf } from './report.ts';

const from = (...providers: PlaceProviderId[]): Itinerary => {
  const trip = sampleItinerary();
  trip.days
    .flatMap((day) => day.activities)
    .forEach((stop, i) => {
      const provider = providers[i % providers.length]!;
      Object.assign(stop, { place: { provider, id: `${provider}:${i}` }, verification: 'verified' });
    });
  return trip;
};

describe('placesOf', () => {
  it('knows when every match is one of the demo’s made-up places', () => {
    expect(placesOf(from('mock'))).toMatchObject({ sample: true, sources: ['demo data'] });
    expect(placesOf(from('osm'))).toMatchObject({ sample: false });
    expect(placesOf(from('mock', 'osm'))).toMatchObject({ sample: false });
  });
});
