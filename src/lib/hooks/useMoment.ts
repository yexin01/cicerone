import { useMemo } from 'react';
import type { Itinerary } from '../../../shared/schemas.ts';
import { destinationNow, isTripActiveOn, type LocalMoment } from '../trip/selectors.ts';
import { useNow } from './useNow.ts';

/**
 * The clock at the destination, for what can still be changed in a plan. It runs in steps of five
 * minutes and only on days of the trip: otherwise the date is all that counts, and what depends on
 * it does not have to be worked out again every minute.
 */
export function useMoment(trip: Itinerary): LocalMoment {
  const { date, time } = destinationNow(trip, useNow());
  const clock = isTripActiveOn(trip, date) ? `${time.slice(0, 4)}${time.slice(4) < '5' ? 0 : 5}` : '00:00';
  return useMemo(() => ({ date, time: clock }), [date, clock]);
}
