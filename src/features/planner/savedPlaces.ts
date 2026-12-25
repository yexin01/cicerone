/**
 * Places the traveler saved earlier, offered for the next plan. Today these are the saved places
 * of their trips.
 */

import { useMemo } from 'react';
import { useTripList } from '../../lib/stores/trips.ts';
import { tripName } from '../../lib/trip/labels.ts';
import type { WishlistItem } from '../../../shared/schemas.ts';

export interface SavedPlace {
  key: string;
  name: string;
  city: string | undefined;
  /** Where it was saved. */
  from: string;
  item: WishlistItem;
  /** Index in `item.places`; `null` for a saved note without places. */
  index: number | null;
}

const nameOf = (item: WishlistItem) => (item.analysis?.possibleName || item.content).trim().slice(0, 120);

export function collectSavedPlaces(
  sources: ReadonlyArray<{ from: string; wishlist: WishlistItem[] }>,
): SavedPlace[] {
  const found = new Map<string, SavedPlace>();
  for (const { from, wishlist } of sources) {
    for (const item of wishlist) {
      const places = item.places ?? [];
      const entries = places.length > 0 ? places.map((place, index) => ({ place, index })) : [null];
      for (const entry of entries) {
        const name = entry ? entry.place.name.trim() : nameOf(item);
        const city = entry?.place.city;
        const key = `${name}|${city ?? ''}`.toLowerCase();
        if (name && !found.has(key)) {
          found.set(key, { key, name, city, from, item, index: entry?.index ?? null });
        }
      }
    }
  }
  return [...found.values()];
}

/** The ones in the destination first. */
export function sortForDestination(places: SavedPlace[], destination: string): SavedPlace[] {
  const wanted = destination.toLowerCase();
  const here = (place: SavedPlace) => !!place.city && wanted.includes(place.city.toLowerCase());
  return [...places].sort((a, b) => Number(here(b)) - Number(here(a)));
}

/** The chosen places as wishlist items, each holding only what was chosen from it. */
export function chosenWishlist(places: SavedPlace[], keys: readonly string[]): WishlistItem[] {
  const chosen = places.filter((place) => keys.includes(place.key));
  const items = [...new Set(chosen.map((place) => place.item))];
  return items.slice(0, 50).map((item) => {
    if (!item.places?.length) return item;
    const kept = new Set(chosen.filter((place) => place.item === item).map((place) => place.index));
    return { ...item, places: item.places.filter((_, index) => kept.has(index)) };
  });
}

export function useSavedPlaces(): SavedPlace[] {
  const trips = useTripList();
  return useMemo(
    () => collectSavedPlaces(trips.map(({ trip }) => ({ from: tripName(trip), wishlist: trip.wishlist }))),
    [trips],
  );
}
