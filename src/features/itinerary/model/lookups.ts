/** Small lookups the timeline shares. */

import type { ActivityType, Itinerary } from '../../../../shared/schemas.ts';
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

/**
 * Whether "Not verified" is worth saying: for places someone might go to. A note, a transfer or a
 * blocked hour is not a claim about the world.
 */
export const claimsAPlace = (type: ActivityType): boolean =>
  !['blocked', 'transport', 'logistics', 'custom'].includes(type);
