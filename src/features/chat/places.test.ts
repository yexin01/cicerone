import { describe, expect, it } from 'vitest';
import type { PlaceSummary } from '../../../shared/schemas.ts';
import { activityFor } from './places.ts';

const place = (patch: Partial<PlaceSummary>): PlaceSummary => ({
  provider: 'osm',
  id: 'node/1',
  name: 'Somewhere',
  ...patch,
});
const of = (name: string, primaryType: string, types: string[], primaryTypeLabel?: string) =>
  place({ name, primaryType, types: [primaryType, ...types], ...(primaryTypeLabel && { primaryTypeLabel }) });

describe('the kind of stop a place card becomes', () => {
  it.each([
    [of('Museo del Gelato', 'museum', ['tourism=museum'], 'Museum'), undefined, 'culture'],
    [of('Coffee Museum', 'museum', ['tourism=museum'], 'Museum'), undefined, 'culture'],
    [of('Palazzo Braschi', 'museum', ['tourism=museum'], 'Museum'), 'museums near our lunch spot', 'culture'],
    [of('Fontana di Trevi', 'attraction', ['tourism=attraction'], 'Attraction'), undefined, 'culture'],
    [of('Funaoka Onsen', 'public_bath', ['amenity=public_bath'], 'Public bath'), undefined, 'custom'],
    [of('Villa Borghese', 'parking', ['amenity=parking'], 'Parking'), undefined, 'custom'],
    [of('Museum Café', 'cafe', ['food', 'amenity=cafe'], 'Café'), 'coffee near the museum', 'food'],
    [of('The Winchester', 'bar', ['amenity=pub'], 'Bar'), undefined, 'food'],
    [of('Yellow Bar', 'nightclub', ['amenity=nightclub'], 'Nightclub'), undefined, 'nightlife'],
    // nothing from the provider: what was searched says more than the name
    [place({ name: 'The Bishop' }), 'pub with live music', 'nightlife'],
    [place({ name: 'Trattoria Museum Lane' }), 'dinner near the river', 'food'],
    [place({ name: 'City Park' }), undefined, 'nature'],
  ])('%o searched as %s is %s', (found, searched, type) => {
    expect(activityFor(found, { ownName: false, ...(searched ? { searched } : {}) }).type).toBe(type);
  });

  it('has its hour when it is a meal and the search said which', () => {
    const found = of('Da Enzo', 'restaurant', ['amenity=restaurant'], 'Restaurant');
    const time = (searched: string, place = found) => activityFor(place, { ownName: false, searched }).time;
    expect(time('dinner in Trastevere')).toBe('19:30');
    expect(time('lunch near the Forum')).toBe('12:30');
    expect(time('gluten-free restaurants')).toBeUndefined();
    const museum = of('Palazzo Braschi', 'museum', ['tourism=museum'], 'Museum');
    expect(time('museums near our lunch spot', museum)).toBeUndefined();
  });
});
