import { describe, expect, it } from 'vitest';
import { guessStopType } from './stopType.ts';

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
