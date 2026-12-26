import { expect, it } from 'vitest';
import type { WishlistItem } from '../../../shared/schemas.ts';
import { collectSavedPlaces, sortForDestination } from './savedPlaces.ts';

it('offers what is in or near the destination first, whether or not it says its town', () => {
  const favorites: WishlistItem = {
    id: 'imp-1',
    content: 'x',
    type: 'text',
    places: [
      { name: 'Ramen counter', location: { lat: 35.68, lng: 139.76 } },
      { name: 'A friend’s tip' },
      { name: 'Monster park', around: { lat: 42.49, lng: 12.25 } },
      { name: 'Trastevere bar', location: { lat: 41.889, lng: 12.469 } },
      { name: 'Pantheon', city: 'Rome' },
    ],
  };
  const places = collectSavedPlaces([{ where: 'saved for later', wishlist: [favorites] }]);
  const names = (destination: Parameters<typeof sortForDestination>[1]) =>
    sortForDestination(places, destination).map((place) => place.name);
  expect(names({ name: 'Rome, Italy', location: { lat: 41.89, lng: 12.48 } })).toEqual([
    'Pantheon',
    'Trastevere bar',
    'Monster park',
    'A friend’s tip',
    'Ramen counter',
  ]);
  expect(names({ name: 'Rome' })[0]).toBe('Pantheon');
  expect(names({ name: '' })).toEqual(places.map((place) => place.name));
});
