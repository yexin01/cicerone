import { describe, expect, it } from 'vitest';
import { kindOfPlace, kindOfWords, visitOf, type PlaceTypes } from './placeKind.ts';

/** As a provider describes it: the main type, its label, every type. */
const typed = (primaryType: string, types: string[] = [], label?: string): PlaceTypes => ({
  primaryType,
  types: [primaryType, ...types],
  ...(label ? { primaryTypeLabel: label } : {}),
});

describe('kindOfWords', () => {
  it.each([
    ['Dinner with Anna', 'food'],
    ['Dinner at the castle', 'food'],
    ['Café Gilli', 'food'],
    ['museum', 'culture'],
    ["Bishop's Palace", 'culture'],
    ['Spa afternoon', 'leisure'],
    ['Work call', 'blocked'],
    ['Train to Siena', 'transport'],
    ['Taxi to the museum', 'transport'],
    ['Train museum', 'culture'],
    ['Free time around the old town', 'blocked'],
    ['Art galleries', 'culture'],
    ['Check in at the Palace Hotel', 'logistics'],
    ['Check-out', 'logistics'],
    ['Check out of the Palace Hotel', 'logistics'],
    ['Check out the castle', 'culture'],
    ['Hotel bar', 'nightlife'],
    ['Back to the hotel', 'logistics'],
    ['Something', undefined],
    ['Parking', undefined],
  ])('takes %s for %s', (words, kind) => {
    expect(kindOfWords(words)).toBe(kind);
  });
});

describe('kindOfPlace', () => {
  it.each([
    // what open data and Google call their places
    [typed('museum', ['tourism=museum'], 'Museum'), 'culture'],
    [typed('historical_landmark'), 'culture'],
    [typed('church', ['amenity=place_of_worship'], 'Mosque'), 'culture'],
    [typed('tower', ['man_made=tower']), 'culture'],
    [typed('nature_reserve'), 'nature'],
    [typed('theme_park'), 'leisure'],
    [typed('movie_theater'), 'leisure'],
    [typed('public_bath', ['amenity=public_bath'], 'Public bath'), 'leisure'],
    [typed('market', ['food', 'amenity=marketplace'], 'Market'), 'shopping'],
    [typed('clothes', ['shop=clothes']), 'shopping'],
    [typed('bar', ['amenity=pub'], 'Bar'), 'nightlife'],
    [typed('bar_and_grill', ['bar', 'restaurant', 'food']), 'food'],
    [typed('night_club'), 'nightlife'],
    [typed('noodle_shop'), 'food'],
    [typed('playground', ['leisure=playground'], 'Playground'), 'leisure'],
    [typed('garden_center'), 'shopping'],
    [typed('parking', ['amenity=parking'], 'Parking'), 'custom'],
    [typed('park_and_ride'), 'custom'],
    [typed('rv_park'), 'custom'],
    [typed('bed_and_breakfast', ['lodging']), 'custom'],
    // it has a restaurant, and is none
    [typed('hotel', ['lodging', 'restaurant', 'food']), 'custom'],
    [{ types: ['restaurant', 'museum'] }, 'culture'],
    [{ types: ['food', 'market'] }, 'shopping'],
    // what is said of every sight decides only when nothing else does
    [typed('attraction', ['tourism=attraction'], 'Attraction'), 'culture'],
    [typed('tourist_attraction', ['park']), 'nature'],
    [typed('university'), undefined],
  ])('%o is %s', (place, kind) => {
    expect(kindOfPlace(place)).toBe(kind);
  });

  it('goes by the words only where the provider says nothing', () => {
    const museum = typed('museum', ['tourism=museum'], 'Museum');
    expect(kindOfPlace(museum, 'museums near our lunch spot', 'Museo del Gelato')).toBe('culture');
    // where strict billing terms leave no type, the words are all there is
    expect(kindOfPlace({}, 'museums near our lunch spot')).toBe('culture');
    expect(kindOfPlace({}, 'dinner near the castle')).toBe('food');
    expect(kindOfPlace({}, 'pub with live music', 'The Bishop')).toBe('nightlife');
    expect(kindOfPlace({}, 'dinner near the river', 'Trattoria Museum Lane')).toBe('food');
    expect(kindOfPlace({}, '', 'City Park')).toBe('nature');
    expect(kindOfPlace({}, 'things to do', 'The Bishop')).toBeUndefined();
  });

  it('is a meal for whoever asks for one, wherever it is served', () => {
    const pub = { ...typed('pub', ['bar', 'restaurant', 'food'], 'Pub'), name: 'The Old Bakery' };
    expect(kindOfPlace(pub, 'dinner', pub.name)).toBe('food');
    expect(kindOfPlace(typed('hotel', ['lodging', 'restaurant']), 'breakfast near the river')).toBe('food');
    expect(kindOfPlace(typed('market', ['food']), 'Lunch')).toBe('food');
    expect(kindOfPlace(typed('bar', ['amenity=bar'], 'Bar'), 'Coffee')).toBe('food');
    // nobody asked for one: the name on the door means nothing
    expect(kindOfPlace(pub, '', pub.name)).toBe('nightlife');
    expect(kindOfPlace(pub, 'live music', pub.name)).toBe('nightlife');
    // or what they asked for is something else
    expect(kindOfPlace(typed('market', ['food']), 'food market')).toBe('shopping');
    expect(kindOfPlace(typed('museum', ['restaurant']), 'museum café')).toBe('culture');
    // or nobody says that there is anything to eat
    expect(kindOfPlace(typed('hotel', ['lodging']), 'dinner')).toBe('custom');
  });
});

describe('visitOf', () => {
  const restaurant = typed('restaurant', ['amenity=restaurant'], 'Restaurant');

  it('gives a meal its hour when the words say which one it is', () => {
    expect(visitOf('food', restaurant, 'dinner in Trastevere')).toEqual({
      type: 'food',
      time: '19:30',
      durationMinutes: 90,
    });
    expect(visitOf('food', restaurant, 'Lunch')).toMatchObject({ time: '12:30' });
    expect(visitOf('food', restaurant, 'gluten-free restaurants')).toEqual({
      type: 'food',
      durationMinutes: 75,
    });
    // the first that names a meal counts, and only what was asked for, not where
    expect(visitOf('food', restaurant, 'dinner in Soho', 'The Breakfast Club').time).toBe('19:30');
    expect(visitOf('food', typed('cafe'), 'coffee near our dinner place')).toEqual({
      type: 'food',
      durationMinutes: 30,
    });
    expect(visitOf('food', restaurant, 'coffee')).toEqual({ type: 'food', durationMinutes: 30 });
    // a museum near the lunch spot is none
    expect(visitOf('culture', {}, 'lunch')).toEqual({ type: 'culture', durationMinutes: 90 });
  });

  it.each([
    [typed('viewpoint'), 30],
    [typed('garden'), 45],
    [typed('national_park'), 60],
    [typed('pharmacy'), 15],
    [typed('atm'), 10],
    [typed('supermarket'), 30],
    [typed('museum'), 90],
  ])('%o takes %i minutes', (place, minutes) => {
    expect(visitOf(kindOfPlace(place) ?? 'custom', place).durationMinutes).toBe(minutes);
  });
});
