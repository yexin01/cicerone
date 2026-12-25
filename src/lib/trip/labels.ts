/** Plain-language labels for a trip, shared by the app shell and the features that list trips. */

import { formatDate } from '../../../shared/engine/time.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import type { TripWarnings } from '../stores/trips.ts';
import { tripDateRange } from './selectors.ts';

export const tripName = (trip: Itinerary): string =>
  trip.title.trim() || trip.destination.trim() || 'Untitled trip';

/** "May 4 – May 9, 2026", one date for a day trip, `null` when the trip has no dates. */
export function formatTripDates(trip: Itinerary, locale?: string): string | null {
  const range = tripDateRange(trip);
  if (!range) return null;
  const { start, end } = range;
  const short: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
  const full: Intl.DateTimeFormatOptions = { ...short, year: 'numeric' };
  if (start === end) return formatDate(start, locale, full);
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  return `${formatDate(start, locale, sameYear ? short : full)} – ${formatDate(end, locale, full)}`;
}

/**
 * How many findings need the traveler (problems and warnings), and how many are only worth knowing
 * ("book ahead"): the second kind should not look like something is wrong.
 */
export function warningCounts({ trip, byActivity }: TripWarnings): { attention: number; notes: number } {
  const all = [...trip, ...Object.values(byActivity).flat()];
  const notes = all.filter((warning) => warning.severity === 'info').length;
  return { attention: all.length - notes, notes };
}

/** "1 traveler", "3 travelers". */
export function countLabel(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "45 seconds", "9 minutes". */
export function waitLabel(seconds: number): string {
  return seconds < 90
    ? countLabel(Math.max(1, Math.ceil(seconds)), 'second')
    : countLabel(Math.ceil(seconds / 60), 'minute');
}
