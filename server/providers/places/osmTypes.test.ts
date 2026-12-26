import { describe, expect, it } from 'vitest';
import { CATEGORIES, categoryForQuery, categoryForType, describeTag, whereInQuery } from './osmTypes.ts';
import { boxAround, isPlausibleMatch, splitQuery } from './proximity.ts';
import { haversineMeters } from '../../../shared/engine/geo.ts';

describe('type mapping', () => {
  it.each([
    ['restaurant', 'amenity=restaurant'],
    ['cafe', 'amenity=cafe'],
    ['bar', 'amenity=pub'],
    ['museum', 'tourism=museum'],
    ['gallery', 'tourism=gallery'],
    ['art_gallery', 'tourism=gallery'],
    ['park', 'leisure=park'],
    ['viewpoint', 'tourism=viewpoint'],
    ['attraction', 'tourism=attraction'],
    ['tourist_attraction', 'tourism=attraction'],
    ['hotel', 'tourism=hotel'],
    ['lodging', 'tourism=hostel'],
    ['supermarket', 'shop=supermarket'],
    ['pharmacy', 'amenity=pharmacy'],
    ['atm', 'amenity=atm'],
    ['toilets', 'amenity=toilets'],
    ['Station', 'railway=station'],
  ])('maps %s to OSM tags', (type, tag) => {
    expect(categoryForType(type)?.tags).toContain(tag);
  });

  it('knows nothing about other words, including object members', () => {
    expect(categoryForType('spaceport')).toBeUndefined();
    expect(categoryForType('constructor')).toBeUndefined();
  });

  it('labels a feature of every category as that category', () => {
    for (const category of CATEGORIES) {
      const [key = '', value = ''] = (category.tags[0] ?? '').split('=');
      const described = describeTag(key, value);
      expect(described.types).toContain(category.tags[0]);
      expect(described.label).toBeTruthy();
    }
  });

  it('describes tags readably', () => {
    expect(describeTag('amenity', 'restaurant')).toEqual({
      primaryType: 'restaurant',
      label: 'Restaurant',
      types: ['restaurant', 'food', 'amenity=restaurant'],
    });
    expect(describeTag('tourism', 'museum').primaryType).toBe('museum');
    expect(describeTag('amenity', 'place_of_worship', { religion: 'shinto' }).label).toBe('Shrine');
    expect(describeTag('man_made', 'water_tower')).toMatchObject({
      primaryType: 'water_tower',
      label: 'Water tower',
    });
    expect(describeTag('building', 'yes').primaryType).toBe('building');
  });

  it.each([
    ['things to do in Rome', 'attraction'],
    ['food in Rome', 'restaurant'],
    ['best restaurants near the Pantheon', 'restaurant'],
    ['museums', 'museum'],
    ['art museums in Florence, Italy', 'museum'],
    ['coffee', 'cafe'],
    ['coffee shops', 'cafe'],
    ['ramen near Shibuya', 'restaurant'],
    ['bookshop', 'book_store'],
  ])('reads %j as a search for a kind of place', (query, type) => {
    expect(categoryForQuery(query)?.type).toBe(type);
  });

  it.each([
    ['best noodles in Toronto', '["cuisine"~"noodle"]'],
    ['sandwiches', '["cuisine"~"sandwich"]'],
    ['vegan pizza near me', '["diet:vegan"~"^(yes|only)$"]["cuisine"~"pizza"]'],
    ['food', undefined],
  ])('asks for the kitchen that %j names', (query, filter) => {
    expect(categoryForQuery(query)).toMatchObject({ type: 'restaurant' });
    expect(categoryForQuery(query)?.filter).toBe(filter);
  });

  it.each([
    ['museums in Florence, Italy', { place: 'Florence, Italy', whole: true }],
    ['museums, Florence', { place: 'Florence', whole: true }],
    ['food near the Colosseum', { place: 'Colosseum', whole: false }],
    ['things to do in The Hague in July', { place: 'The Hague', whole: true }],
    ['museums', undefined],
    ['coffee near me', undefined],
    ['restaurants in the old town', undefined],
    ['things to do in winter', undefined],
  ])('reads where %j looks', (query, where) => {
    expect(whereInQuery(query)).toEqual(where);
  });

  it.each([
    'Colosseum, Rome',
    'Natural History Museum',
    'Hard Rock Cafe',
    'Cafe Florian',
    'Curry 36, Berlin',
    'Ichiran Ramen, Tokyo',
    'bars and museums',
    '',
  ])('reads %j as a name', (query) => {
    expect(categoryForQuery(query)).toBeUndefined();
  });
});

describe('proximity', () => {
  const rome = { lat: 41.9, lng: 12.49 };
  const atlanta = { lat: 33.75, lng: -84.39 };

  it('splits a name from its area', () => {
    expect(splitQuery(' Uffizi Gallery, Florence, Italy ')).toEqual({
      name: 'Uffizi Gallery',
      area: 'Florence',
      region: 'Italy',
    });
  });

  it('holds results to the radius', () => {
    const search = { query: 'x', near: rome, radiusMeters: 500 };
    expect(isPlausibleMatch({ location: { lat: 41.903, lng: 12.49 } }, search)).toBe(true);
    expect(isPlausibleMatch({ location: { lat: 41.95, lng: 12.49 } }, search)).toBe(false);
  });

  it('rejects a far match unless the query names its area', () => {
    const florence = { location: { lat: 43.77, lng: 11.25 }, areas: ['Florence', 'Tuscany'] };
    expect(isPlausibleMatch(florence, { query: 'Uffizi', near: rome })).toBe(false);
    expect(isPlausibleMatch(florence, { query: 'Uffizi, Rome', near: rome })).toBe(false);
    expect(isPlausibleMatch(florence, { query: 'Uffizi, Florence', near: rome })).toBe(true);
  });

  it('never takes a namesake on another continent for a day trip', () => {
    const virginia = { location: { lat: 38.9, lng: -77.26 }, areas: ['Vienna', 'Virginia'] };
    const vienna = { lat: 48.21, lng: 16.37 };
    expect(isPlausibleMatch(virginia, { query: 'Cafe Central, Vienna', near: vienna })).toBe(false);
  });

  it('holds a named country too', () => {
    const virginia = {
      location: { lat: 38.9, lng: -77.26 },
      areas: ['Vienna', 'Virginia', 'United States'],
    };
    const verify = (query: string) => isPlausibleMatch(virginia, { query, verifying: true });
    expect(verify('Cafe, Vienna, Austria')).toBe(false);
    expect(verify('Cafe, Vienna, United States')).toBe(true);
    expect(verify('Cafe, Vienna, VA')).toBe(true);
  });

  it('checks the area of a single looked-up place when there is no position', () => {
    const result = { location: atlanta, areas: ['Atlanta', 'Georgia'] };
    expect(isPlausibleMatch(result, { query: 'Colosseum, Rome', verifying: true })).toBe(false);
    expect(isPlausibleMatch(result, { query: 'Colosseum, Atlanta', verifying: true })).toBe(true);
    expect(isPlausibleMatch(result, { query: 'Colosseum, Rome' })).toBe(true);
  });

  it('does not accept an area on a vague word alone', () => {
    const result = { location: atlanta, areas: ['San Jose'] };
    expect(isPlausibleMatch(result, { query: 'Pier 39, San Francisco', verifying: true })).toBe(false);
  });

  it('boxes a circle', () => {
    const box = boxAround(rome, 1000);
    expect(haversineMeters(rome, { lat: box.north, lng: rome.lng })).toBeCloseTo(1000, -2);
    expect(haversineMeters(rome, { lat: rome.lat, lng: box.east })).toBeCloseTo(1000, -2);
    expect(boxAround({ lat: 90, lng: 179.999 }, 50_000).north).toBe(90);
  });
});
