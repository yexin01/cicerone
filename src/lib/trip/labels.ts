/** Plain-language labels for a trip, shared by the app shell and the features that list trips. */

import { formatDate } from '../../../shared/engine/time.ts';
import { countLabel, formatMoney } from '../../../shared/format.ts';
import type { Activity, ActivityWarning, Itinerary } from '../../../shared/schemas.ts';
import type { TripWarnings } from '../stores/trips.ts';
import { tripDateRange } from './selectors.ts';

export { countLabel };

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

/** What was recorded as paid for these stops, to be told when they go; `null` when nothing was. */
export function paidFor(stops: readonly Activity[], currency: string): string | null {
  const paid = stops.reduce((sum, stop) => sum + (stop.actualCost ?? 0), 0);
  return paid > 0 ? `${formatMoney(paid, currency)} you recorded as paid` : null;
}

/** A clash with a locked stop is reported on it twice in the same words; it is one finding. */
export const distinctWarnings = (warnings: readonly ActivityWarning[]): ActivityWarning[] =>
  warnings.filter((w, i) => warnings.findIndex((other) => other.message === w.message) === i);

/**
 * How many findings need the traveler (problems and warnings), and how many are only worth knowing
 * ("book ahead"): the second kind should not look like something is wrong. Counted as the Health
 * panel lists them.
 */
export function warningCounts({ trip, byActivity }: TripWarnings): { attention: number; notes: number } {
  const all = [...trip, ...Object.values(byActivity).flatMap(distinctWarnings)];
  const notes = all.filter((warning) => warning.severity === 'info').length;
  return { attention: all.length - notes, notes };
}

/** "45 seconds", "9 minutes". */
export function waitLabel(seconds: number): string {
  return seconds < 90
    ? countLabel(Math.max(1, Math.ceil(seconds)), 'second')
    : countLabel(Math.ceil(seconds / 60), 'minute');
}
