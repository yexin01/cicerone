/** Places the traveler collected (from links, posts, screenshots) that can be pulled into the plan. */

import { bestDayForPlace, sameName, type BestDay } from '../../../../shared/engine/bestDay.ts';
import { isSafeHttpUrl } from '../../../../shared/links.ts';
import type { NewActivity } from '../../../../shared/ops.ts';
import type { ActivityType, Itinerary, LatLng, PlaceRef, WishlistItem } from '../../../../shared/schemas.ts';
import { destinationNow } from '../../../lib/trip/selectors.ts';

export interface SavedIdea {
  key: string;
  name: string;
  note?: string;
  category?: ActivityType;
  city?: string;
  place?: PlaceRef;
  coordinates?: LatLng;
  address?: string;
  /** Where the idea came from; `url` only when it is safe to link. */
  credit?: { label: string; url?: string };
}

function creditOf(item: WishlistItem): SavedIdea['credit'] {
  const { source } = item;
  const url = [source?.url, item.type === 'url' ? item.content : undefined].find(isSafeHttpUrl);
  const label = [source?.title, source?.author && `by ${source.author}`, source?.siteName]
    .filter(Boolean)
    .join(', ');
  if (label) return { label, ...(url ? { url } : {}) };
  if (url) return { label: new URL(url).hostname, url };
  return item.type === 'image' ? { label: `Screenshot: ${item.content}` } : undefined;
}

/** One entry per place found; an item without places is one idea of its own. */
export function savedIdeas(wishlist: ReadonlyArray<WishlistItem>): SavedIdea[] {
  return wishlist.flatMap((item): SavedIdea[] => {
    const credit = creditOf(item);
    const places = item.places ?? [];
    if (places.length === 0) {
      const name = (item.analysis?.possibleName || (item.type === 'text' ? item.content : ''))
        .trim()
        .slice(0, 200);
      if (!name) return [];
      const note = item.analysis?.summary;
      return [{ key: item.id, name, ...(note ? { note } : {}), ...(credit ? { credit } : {}) }];
    }
    return places.flatMap((found, i): SavedIdea[] => {
      const name = found.name.trim().slice(0, 200);
      if (!name) return [];
      const { place } = found;
      // A Google name or address may not be copied into the trip; other providers' may.
      const address = place && place.provider !== 'google' ? place.address : undefined;
      const coordinates = place?.location ?? found.location;
      return [
        {
          key: `${item.id}:${i}`,
          name,
          ...(found.note ? { note: found.note } : {}),
          ...(found.category ? { category: found.category } : {}),
          ...(found.city ? { city: found.city } : {}),
          ...(place ? { place: { provider: place.provider, id: place.id } } : {}),
          ...(coordinates ? { coordinates } : {}),
          ...(address ? { address } : {}),
          ...(credit ? { credit } : {}),
        },
      ];
    });
  });
}

export function dayWithIdea(trip: Itinerary, idea: SavedIdea): number | null {
  const day = trip.days.find((d) =>
    d.activities.some((a) => (idea.place && a.place?.id === idea.place.id) || sameName(a.title, idea.name)),
  );
  return day?.dayNumber ?? null;
}

export type { BestDay };

export function bestDayFor(trip: Itinerary, idea: SavedIdea): BestDay | null {
  return bestDayForPlace(trip, idea, destinationNow(trip).date);
}

const LENGTHS: Partial<Record<ActivityType, number>> = {
  culture: 90,
  food: 75,
  nature: 90,
  leisure: 90,
  nightlife: 120,
};

export function ideaActivity(idea: SavedIdea): NewActivity {
  const type = idea.category ?? 'custom';
  return {
    title: idea.name,
    type,
    durationMinutes: LENGTHS[type] ?? 60,
    ...(idea.note ? { description: idea.note.slice(0, 2000) } : {}),
    ...(idea.address ? { location: idea.address.slice(0, 300) } : {}),
    ...(idea.place ? { place: idea.place } : {}),
    ...(idea.coordinates ? { coordinates: idea.coordinates } : {}),
  };
}
