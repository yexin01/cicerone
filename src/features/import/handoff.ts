/**
 * A booking read before there was any trip, waiting for trip setup to take it. Held in memory
 * only: after a reload it is gone.
 */

import type { ImportBookingResponse } from '../../../shared/api.ts';

let waiting: ImportBookingResponse | undefined;

export function leaveForSetup(booking: ImportBookingResponse): void {
  waiting = booking;
}

/** Hands it over once. */
export function takeForSetup(): ImportBookingResponse | undefined {
  const booking = waiting;
  waiting = undefined;
  return booking;
}
