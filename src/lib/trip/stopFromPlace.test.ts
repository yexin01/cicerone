import { describe, expect, it } from 'vitest';
import type { PlaceSummary } from '../../../shared/schemas.ts';
import { stopFromPlace } from './stopFromPlace.ts';

const osm: PlaceSummary = {
  provider: 'osm',
  id: 'osm:node/1',
  name: 'Da Enzo',
  address: 'Via dei Vascellari 29, Rome',
  location: { lat: 41.888, lng: 12.477 },
  primaryType: 'restaurant',
  types: ['restaurant', 'food'],
};
const google: PlaceSummary = { ...osm, provider: 'google', id: 'ChIJenzo', name: 'Their Name' };

describe('the stop a place becomes', () => {
  it('has the name, the place and the hour of the meal that was searched for', () => {
    expect(stopFromPlace(osm, { searched: 'dinner in Trastevere' })).toEqual({
      title: 'Da Enzo',
      location: 'Via dei Vascellari 29, Rome',
      type: 'food',
      time: '19:30',
      durationMinutes: 90,
      place: { provider: 'osm', id: 'osm:node/1' },
      coordinates: osm.location,
    });
  });

  it('never keeps a name or an address of Google’s', () => {
    const titles = [
      stopFromPlace(google, { searched: 'pasta near the river' }),
      stopFromPlace(google),
      stopFromPlace(google, { title: 'Lunch with Anna', searched: 'pasta' }),
    ];
    expect(titles.map((stop) => stop.title)).toEqual([
      'Pasta near the river',
      'Food stop',
      'Lunch with Anna',
    ]);
    expect(titles[2]).toMatchObject({ time: '12:30', place: { provider: 'google', id: 'ChIJenzo' } });
    for (const stop of titles) {
      expect(stop).not.toHaveProperty('location');
      expect(JSON.stringify(stop)).not.toContain('Their Name');
    }
  });

  it('goes by the search before the name on the door', () => {
    const cafe = { ...osm, name: 'The Breakfast Club' };
    expect(stopFromPlace(cafe, { searched: 'dinner in Soho' }).time).toBe('19:30');
    // also where the name comes back as a title
    expect(stopFromPlace(cafe, { searched: 'dinner in Soho', title: cafe.name }).time).toBe('19:30');
  });

  it('is the dinner that was searched for, also in a pub', () => {
    const pub = { ...google, primaryType: 'pub', types: ['pub', 'bar', 'restaurant', 'food'] };
    expect(stopFromPlace(pub, { searched: 'dinner' })).toMatchObject({
      title: 'Dinner',
      type: 'food',
      time: '19:30',
      durationMinutes: 90,
    });
    expect(stopFromPlace(pub)).toMatchObject({ title: 'Night out', type: 'nightlife' });
  });

  it('is made of the words alone when no place was matched', () => {
    expect(stopFromPlace(undefined, { title: 'Dinner at Marta’s' })).toEqual({
      title: 'Dinner at Marta’s',
      type: 'food',
      time: '19:30',
      durationMinutes: 90,
    });
    expect(stopFromPlace(undefined, { title: 'Lookout', type: 'nature' })).toEqual({
      title: 'Lookout',
      type: 'nature',
      durationMinutes: 60,
    });
    expect(stopFromPlace(undefined).title).toBe('Saved place');
  });
});
