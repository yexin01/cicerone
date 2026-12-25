/**
 * A booking read before there was any trip, waiting for trip setup to take it. Held in memory and
 * only for a moment: trip setup opens at once, and a booking that was not taken then must not turn
 * up in a trip planned later.
 */

import type { ImportBookingResponse } from '../../../shared/api.ts';

/** Long enough for trip setup to load on a slow connection. */
const WAITS_MS = 60_000;

let waiting: { booking: ImportBookingResponse; at: number } | undefined;

export function leaveForSetup(booking: ImportBookingResponse): void {
  waiting = { booking, at: Date.now() };
}

/** Hands it over once. */
export function takeForSetup(): ImportBookingResponse | undefined {
  const left = waiting;
  waiting = undefined;
  return left && Date.now() - left.at < WAITS_MS ? left.booking : undefined;
}
