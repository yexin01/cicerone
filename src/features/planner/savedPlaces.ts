/**
 * Places the traveler saved earlier, offered for the next plan: what waits in "Saved for later" and
 * the saved places of their trips. Names are the ones the imported source used; a map provider's
 * names are never read here, because the draft keeps what was chosen by name.
 */

import { useMemo } from 'react';
import { useTripList } from '../../lib/stores/trips.ts';
import { tripName } from '../../lib/trip/labels.ts';
import { haversineMeters } from '../../../shared/engine/geo.ts';
import type { LatLng, WishlistItem } from '../../../shared/schemas.ts';
import { useSavedForLater } from '../import/index.ts';

/** The planner works with this many saved places in one plan. */
export const MAX_PLACES_PER_PLAN = 20;

export interface SavedPlace {
  key: string;
  name: string;
  city: string | undefined;
  /** Where it is kept, in words: "saved for later", "saved in <trip>". */
  where: string;
  item: WishlistItem;
  /** Index in `item.places`; `null` for a saved note without places. */
  index: number | null;
}

/** A saved item without places is planned by the name it was given; one without a name is not. */
const nameOf = (item: WishlistItem) => (item.analysis?.possibleName ?? '').trim().slice(0, 120);

export function collectSavedPlaces(
  sources: ReadonlyArray<{ where: string; wishlist: WishlistItem[] }>,
): SavedPlace[] {
  const found = new Map<string, SavedPlace>();
  for (const { where, wishlist } of sources) {
    for (const item of wishlist) {
      const places = item.places ?? [];
      const entries = places.length > 0 ? places.map((place, index) => ({ place, index })) : [null];
      for (const entry of entries) {
        const name = entry ? entry.place.name.trim() : nameOf(item);
        const city = entry?.place.city;
        const key = `${name}|${city ?? ''}`.toLowerCase();
        if (name && !found.has(key)) {
          found.set(key, { key, name, city, where, item, index: entry?.index ?? null });
        }
      }
    }
  }
  return [...found.values()];
}

/** How far away a place is taken to be that does not say where it is. */
const UNPLACED_METERS = 300_000;

/** The ones in the destination first, then those closest to it: map files name no town. */
export function sortForDestination(
  places: SavedPlace[],
  { name, location }: { name: string; location?: LatLng | undefined },
): SavedPlace[] {
  const wanted = name.toLowerCase();
  const away = ({ city, item, index }: SavedPlace) => {
    if (city && wanted.includes(city.toLowerCase())) return 0;
    const saved = index === null ? undefined : item.places?.[index];
    const at = saved?.place?.location ?? saved?.location ?? saved?.around;
    return location && at ? haversineMeters(location, at) : UNPLACED_METERS;
  };
  return places
    .map((place) => ({ place, meters: away(place) }))
    .sort((a, b) => a.meters - b.meters)
    .map(({ place }) => place);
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
  const later = useSavedForLater();
  const trips = useTripList();
  return useMemo(
    () =>
      collectSavedPlaces([
        { where: 'saved for later', wishlist: later },
        ...trips.map(({ trip }) => ({ where: `saved in ${tripName(trip)}`, wishlist: trip.wishlist })),
      ]),
    [later, trips],
  );
}
