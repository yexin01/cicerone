/** Words and links for the places the map lists. */

import {
  activityLinks,
  activityMapPoint,
  googleMapsDirectionsUrl,
  googleMapsPlaceUrl,
} from '../../../shared/links.ts';
import type { Activity, ActivityType, Itinerary, LatLng, PlaceRef } from '../../../shared/schemas.ts';

export const TYPE_LABELS: Record<ActivityType, string> = {
  food: 'Food',
  culture: 'Sight',
  nature: 'Outdoors',
  transport: 'Transport',
  leisure: 'Leisure',
  logistics: 'Logistics',
  blocked: 'Blocked time',
  custom: 'Stop',
  shopping: 'Shopping',
  nightlife: 'Nightlife',
};

export function verificationLabel(
  activity: Activity,
): { text: string; tone: 'success' | 'warning' | 'neutral' } | null {
  if (activity.verification === 'unverified') return { text: 'Unverified', tone: 'warning' };
  // the demo's places are made up: there is nothing to verify
  if (activity.place?.provider === 'mock') return { text: 'Sample place', tone: 'neutral' };
  if (activity.verification === 'verified') return { text: 'Verified', tone: 'success' };
  return activity.verification === 'ambiguous' ? { text: 'Check the place', tone: 'warning' } : null;
}

/** Directions from the previous stop, or from wherever the traveler is for the first one. */
export function directionsUrl(activity: Activity, trip: Itinerary): string | null {
  const fromPrevious = activityLinks(activity, trip).find((link) => link.kind === 'directions');
  if (fromPrevious) return fromPrevious.url;
  const day = trip.days.find((d) => d.activities.some((a) => a.id === activity.id));
  const destination = activityMapPoint(activity, day?.city?.trim() || trip.destination);
  return destination ? (googleMapsDirectionsUrl({ destination })?.url ?? null) : null;
}

/**
 * A place that is not a stop, opened in Google Maps. A Google place is found by its id; elsewhere
 * exact coordinates beat a name that may match something else.
 */
export function placeMapsUrl(place: { name: string; at?: LatLng | undefined; ref?: PlaceRef | undefined }) {
  const google = place.ref?.provider === 'google';
  return googleMapsPlaceUrl({
    name: google || !place.at ? place.name : '',
    ...(google ? { placeId: place.ref!.id } : {}),
    ...(place.at ? { coordinates: place.at } : {}),
  });
}
