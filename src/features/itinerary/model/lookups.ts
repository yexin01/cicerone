/** Small lookups the timeline shares. */

export { claimsAPlace } from '../../../lib/trip/selectors.ts';

import type { Itinerary } from '../../../../shared/schemas.ts';
import { clock, daySpans } from './clock.ts';
import { locate } from './drag.ts';

/** The start of a stop as shown, or `null` when it is gone. */
export function startOf(trip: Itinerary, activityId: string): string | null {
  const found = locate(trip, activityId);
  const span = found && daySpans(found.day.activities)[found.index];
  return span ? clock(span.start) : null;
}

/** Changes whenever any stop's time does. */
export const timesSignature = (trip: Itinerary): string =>
  trip.days.map((d) => d.activities.map((a) => `${a.id}@${a.time}`).join(' ')).join('|');

/** Changes when the travel between stops does. */
export const legsSignature = (trip: Itinerary): string =>
  trip.days.map((d) => d.activities.map((a) => a.leg?.computedAt ?? '').join(' ')).join('|');
