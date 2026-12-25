/** Turning what the traveler typed or picked into a stop. */

import { centroid } from '../../../../shared/engine/geo.ts';
import type { ActivityType, DayPlan, Itinerary, LatLng } from '../../../../shared/schemas.ts';

const HINTS: Array<[RegExp, ActivityType]> = [
  [
    /\b(restaurant|cafe|café|coffee|bakery|bar|food|gelato|gelateria|trattoria|breakfast|brunch|lunch|dinner|tapas|ramen|pizza)\b/i,
    'food',
  ],
  [
    /\b(museum|gallery|church|cathedral|basilica|monument|castle|palace|temple|shrine|theatre|theater|historic)\b/i,
    'culture',
  ],
  [/\b(park|garden|viewpoint|beach|hike|lake|forest|waterfall)\b/i, 'nature'],
  [/\b(shop|shopping|market|store|boutique)\b/i, 'shopping'],
  [/\b(night ?club|nightclub|pub|cocktails?|live music)\b/i, 'nightlife'],
  [/\b(flight|train|bus|ferry|transfer|taxi)\b/i, 'transport'],
  [/\b(check[- ]?in|check[- ]?out|luggage|hotel)\b/i, 'logistics'],
  [/\b(nap|rest|free time|break|work|call|meeting)\b/i, 'blocked'],
];

/** A first guess at the type, from the words or the provider's tags. `null` when nothing says. */
export function guessType(...texts: Array<string | undefined>): ActivityType | null {
  const text = texts.filter(Boolean).join(' ').replaceAll('_', ' ');
  return HINTS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

/** Where to bias a search: the middle of the day's stops, otherwise the trip's centre. */
export function searchCentre(trip: Itinerary, day: DayPlan | undefined): LatLng | undefined {
  const points = (day?.activities ?? []).flatMap((a) => a.coordinates ?? []);
  return centroid(points) ?? trip.center ?? undefined;
}
