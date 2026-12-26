/** Where a nearby search looks, what it can look for and in which order the answers come. */

import { locatedStops, findStop } from '../../lib/trip/selectors.ts';
import { centroid, haversineMeters } from '../../../shared/engine/geo.ts';
import { kindOfPlace } from '../../../shared/engine/placeKind.ts';
import { scoreForProfile } from '../../../shared/personalization.ts';
import type { TravelerProfile } from '../../../shared/profile.ts';
import type { Itinerary, LatLng, PlaceSummary } from '../../../shared/schemas.ts';

export interface Category {
  id: string;
  label: string;
  /** The search words and the provider-neutral place type. */
  words: string;
  type: string;
}

const category = (id: string, label: string, words: string, type: string): Category => ({
  id,
  label,
  words,
  type,
});

export const CATEGORIES: readonly Category[] = [
  category('coffee', 'Coffee', 'coffee', 'cafe'),
  category('lunch', 'Lunch', 'lunch', 'restaurant'),
  category('dinner', 'Dinner', 'dinner', 'restaurant'),
  category('viewpoint', 'Viewpoint', 'viewpoint', 'viewpoint'),
  category('museum', 'Museum', 'museum', 'museum'),
  category('park', 'Park', 'park', 'park'),
  category('pharmacy', 'Pharmacy', 'pharmacy', 'pharmacy'),
  category('atm', 'ATM', 'ATM', 'atm'),
  category('toilets', 'Toilets', 'toilets', 'toilets'),
  category('supermarket', 'Supermarket', 'supermarket', 'supermarket'),
];

export interface Anchor {
  key: string;
  /** For the list of places to search around. */
  label: string;
  at: LatLng;
  radius: number;
}

/** What a result is called where its own name may not be shown: our words and its place in line. */
export const resultName = (words: string, index: number): string =>
  `${words.charAt(0).toUpperCase()}${words.slice(1)}, result ${index + 1}`;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Everything the traveler can search around, the best default first: the selected stop, the stay,
 * the middle of the day, the gaps between its stops, the destination and where they are.
 */
export function anchorsOf(
  trip: Itinerary,
  {
    selectedId,
    dayNumber,
    here,
  }: { selectedId: string | null; dayNumber: number | undefined; here: LatLng | undefined },
): Anchor[] {
  const anchors: Anchor[] = [];
  const selected = selectedId ? findStop(trip, selectedId) : undefined;
  if (selected?.activity.coordinates) {
    const { id, title, coordinates } = selected.activity;
    anchors.push({ key: `stop:${id}`, label: `Near ${title}`, at: coordinates, radius: 1500 });
  }
  const stay = trip.logistics.accommodation;
  if (stay.coordinates) {
    const label = stay.name ? `Near your stay, ${stay.name}` : 'Near your stay';
    anchors.push({ key: 'stay', label, at: stay.coordinates, radius: 1500 });
  }
  const stops = dayNumber === undefined ? [] : locatedStops(trip, dayNumber);
  const points = stops.flatMap((s) => s.activity.coordinates ?? []);
  const middle = centroid(points);
  if (middle) {
    anchors.push({ key: `day:${dayNumber}`, label: `Around day ${dayNumber}`, at: middle, radius: 2500 });
  }
  stops.slice(1).forEach((stop, index) => {
    const from = stops[index]?.activity;
    const to = stop.activity;
    if (!from?.coordinates || !to.coordinates) return;
    const length = haversineMeters(from.coordinates, to.coordinates);
    const halfway = centroid([from.coordinates, to.coordinates]);
    if (!halfway) return;
    anchors.push({
      key: `leg:${from.id}:${to.id}`,
      label: `Between ${from.title} and ${to.title}`,
      at: halfway,
      // half the leg reaches both ends; the margin catches what is just past them
      radius: Math.round(clamp(length / 2 + 250, 500, 20_000)),
    });
  });
  if (trip.center) {
    anchors.push({ key: 'trip', label: `Center of ${trip.destination}`, at: trip.center, radius: 5000 });
  }
  if (here) anchors.push({ key: 'here', label: 'Around you', at: here, radius: 1000 });
  // The stay may be all a trip has: any located stop can still be searched around.
  if (anchors.length === 0) {
    const any = locatedStops(trip)[0]?.activity;
    if (any?.coordinates) {
      anchors.push({ key: `stop:${any.id}`, label: `Near ${any.title}`, at: any.coordinates, radius: 1500 });
    }
  }
  return anchors;
}

export interface Ranked {
  place: PlaceSummary;
  distanceMeters: number | undefined;
  /** Worth pointing out as a match for this traveler. */
  suits: boolean;
}

/** Distances within one step count as equal, so that the traveler's taste can decide between them. */
const STEP_METERS = 200;

/** A remark on every result would tell none apart, so a match has to beat the least suited one. */
export function standingOut(scores: readonly number[]): (score: number) => boolean {
  const least = Math.min(...scores);
  return (score) => score >= 0.2 && score > least;
}

/** Closest first; between places about as far, the better match for the traveler comes first. */
export function rankNearby(
  places: readonly PlaceSummary[],
  from: LatLng,
  words: string,
  profile: TravelerProfile,
): Ranked[] {
  const step = (meters: number | undefined) =>
    meters === undefined ? Number.MAX_SAFE_INTEGER : Math.floor(meters / STEP_METERS);
  const scored = places.map((place) => {
    const distanceMeters = place.location ? haversineMeters(from, place.location) : undefined;
    const type = kindOfPlace(place, words) ?? 'custom';
    const score = scoreForProfile({ type, tags: place.types ?? [] }, profile);
    return { place, distanceMeters, score };
  });
  const standsOut = standingOut(scored.map(({ score }) => score));
  return scored
    .sort(
      (a, b) =>
        step(a.distanceMeters) - step(b.distanceMeters) ||
        b.score - a.score ||
        (a.distanceMeters ?? 0) - (b.distanceMeters ?? 0),
    )
    .map(({ place, distanceMeters, score }) => ({ place, distanceMeters, suits: standsOut(score) }));
}
