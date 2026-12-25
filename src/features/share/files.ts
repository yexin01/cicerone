/** Turning a trip into the files and links that leave the app. */

import { useTripsStore } from '../../lib/stores/trips.ts';
import { tripName } from '../../lib/trip/labels.ts';
import { buildIcs } from '../../../shared/ics.ts';
import {
  encodeSharePayload,
  MAX_SHARE_PAYLOAD_LENGTH,
  toShareable,
  type ShareOptions,
} from '../../../shared/share.ts';
import { sanitizeForSharing, sanitizeForStorage } from '../../../shared/storage.ts';
import type { Itinerary } from '../../../shared/schemas.ts';

/** A link that carries the whole plan; null when the trip is too large for one. */
export function shareLink(trip: Itinerary, options: ShareOptions, origin: string): string | null {
  const payload = encodeSharePayload(toShareable(trip, options));
  return payload.length > MAX_SHARE_PAYLOAD_LENGTH ? null : `${origin}/s#${payload}`;
}

export function fileName(trip: Itinerary, extension: string): string {
  const slug = tripName(trip)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${slug || 'trip'}.${extension}`;
}

/** Google content never goes into a calendar: the file outlives any expiry date. */
export const calendarFile = (trip: Itinerary) => buildIcs(sanitizeForSharing(trip));

/** The traveler's own backup: the same rules as what the browser keeps. */
export const tripFile = (trip: Itinerary, now = new Date().toISOString()) =>
  `${JSON.stringify(sanitizeForStorage(trip, { now }), null, 2)}\n`;

function download(name: string, type: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // Some browsers read the blob after the click has returned.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function downloadCalendar(tripId: string): void {
  const trip = useTripsStore.getState().trips[tripId];
  if (trip) download(fileName(trip, 'ics'), 'text/calendar;charset=utf-8', calendarFile(trip));
}

export function downloadTripFile(tripId: string): void {
  const trip = useTripsStore.getState().trips[tripId];
  if (trip) download(fileName(trip, 'json'), 'application/json', tripFile(trip));
}
