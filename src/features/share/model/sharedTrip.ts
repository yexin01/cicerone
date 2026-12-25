/**
 * A trip that arrives from outside, in a link or from the share backend. Whoever made the link
 * controls every byte of it, so nothing is used before it has passed the same checks.
 */

import { ItinerarySchema, type Itinerary } from '../../../../shared/schemas.ts';
import {
  decodeSharePayload,
  encodeSharePayload,
  MAX_SHARE_PAYLOAD_LENGTH,
} from '../../../../shared/share.ts';
import { sanitizeForSharing } from '../../../../shared/storage.ts';

/** Far beyond any real trip; more would freeze the browser drawing it. */
export const MAX_SHARED_DAYS = 100;
export const MAX_SHARED_STOPS = 1000;

export type LinkProblem = 'damaged' | 'too_large' | 'not_found';
export type SharedTrip = { ok: true; itinerary: Itinerary } | { ok: false; problem: LinkProblem };

const unique = (values: ReadonlyArray<string | number>) => new Set(values).size === values.length;

/** Why a decoded trip still cannot be shown, if it cannot. */
export function displayProblem(itinerary: Itinerary): LinkProblem | null {
  const stops = itinerary.days.flatMap((day) => day.activities);
  if (itinerary.days.length > MAX_SHARED_DAYS || stops.length > MAX_SHARED_STOPS) return 'too_large';
  // Days and stops are told apart by these; a real trip never repeats one.
  return unique(itinerary.days.map((d) => d.dayNumber)) && unique(stops.map((a) => a.id)) ? null : 'damaged';
}

function accept(itinerary: Itinerary): SharedTrip {
  const problem = displayProblem(itinerary);
  // A link made by hand (or long ago) could carry what a shared copy never should.
  return problem ? { ok: false, problem } : { ok: true, itinerary: sanitizeForSharing(itinerary) };
}

/** The trip in the fragment of `/s#...`. */
export function readLinkPayload(payload: string): SharedTrip {
  if (payload.length > MAX_SHARE_PAYLOAD_LENGTH) return { ok: false, problem: 'too_large' };
  const itinerary = decodeSharePayload(payload);
  return itinerary ? accept(itinerary) : { ok: false, problem: 'damaged' };
}

/** What the share backend returned for a token. `null` means switched off or never there. */
export function readStoredShare(value: unknown): SharedTrip {
  if (value === null || value === undefined) return { ok: false, problem: 'not_found' };
  const parsed = ItinerarySchema.safeParse(value);
  if (!parsed.success) return { ok: false, problem: 'damaged' };
  // Through the link format: one place decides the size limit and which URLs may stay.
  return readLinkPayload(encodeSharePayload(parsed.data));
}
