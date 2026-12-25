/** What leaves the device when a trip is shared: the same for a link, a short link and a file. */

import type { Itinerary } from '../../../../shared/schemas.ts';
import { toShareable, type ShareOptions } from '../../../../shared/share.ts';

export function shareableTrip(trip: Itinerary, options: ShareOptions): Itinerary {
  const shared = toShareable(trip, options);
  // What the party can spend is as much theirs as what it paid. Zero means no budget.
  return options.includeCosts ? shared : { ...shared, totalBudget: 0 };
}
