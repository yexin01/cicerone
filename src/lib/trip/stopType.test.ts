import { describe, expect, it } from 'vitest';
import { guessStopType, mealTime } from './stopType.ts';

describe('guessStopType', () => {
  it.each([
    ['Dinner with Anna', 'food'],
    ['Café Gilli', 'food'],
    ['museum', 'culture'],
    ["Bishop's Palace", 'culture'],
    ['Work call', 'blocked'],
    ['Something', null],
    // What open data and Google call their places.
    ['tourism=attraction', 'culture'],
    ['historical_landmark', 'culture'],
    ['nature_reserve', 'nature'],
    ['night_club', 'nightlife'],
    ['amenity=parking', null],
  ])('takes %s for %s', (words, type) => {
    expect(guessStopType(words)).toBe(type);
  });
});

describe('mealTime', () => {
  it.each([
    ['dinner near the river', '19:30'],
    ['Lunch', '12:30'],
    ['breakfast with a view', '08:30'],
    ['coffee', undefined],
    ['', undefined],
  ])('for "%s" is %s', (searched, time) => {
    expect(mealTime('food', searched).time).toBe(time);
    // a museum near the lunch spot is none
    expect(mealTime('culture', searched)).toEqual({});
  });
});
