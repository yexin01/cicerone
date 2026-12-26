/**
 * A trip that arrives from outside, in a link or from the share backend. Whoever made the link
 * controls every byte of it, so nothing is used before it has passed the same checks.
 */

import type { Itinerary } from '../../../../shared/schemas.ts';
import { MAX_SHARE_PAYLOAD_LENGTH, readSharedTrip, unpackSharePayload } from '../../../../shared/share.ts';
import { sanitizeForSharing } from '../../../../shared/storage.ts';

/** Far beyond any real trip; more would freeze the browser drawing it. */
export const MAX_SHARED_DAYS = 100;
export const MAX_SHARED_STOPS = 1000;
/** Characters of JSON behind a short link. A month of full days is about 200,000. */
export const MAX_STORED_LENGTH = 3_000_000;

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

function accept(received: Itinerary): SharedTrip {
  const problem = displayProblem(received);
  if (problem) return { ok: false, problem };
  // A link made by hand (or long ago) could carry what a shared copy never should. The assistant and
  // the planner take the wishes of a trip for those of its owner, who is whoever saves the copy.
  const itinerary = sanitizeForSharing(received);
  delete itinerary.preferences;
  return { ok: true, itinerary };
}

/** The trip in the fragment of `/s#...`. */
export async function readLinkPayload(payload: string): Promise<SharedTrip> {
  if (payload.length > MAX_SHARE_PAYLOAD_LENGTH) return { ok: false, problem: 'too_large' };
  const itinerary = await unpackSharePayload(payload);
  return itinerary ? accept(itinerary) : { ok: false, problem: 'damaged' };
}

/** What the share backend returned for a token. `null` means switched off or never there. */
export function readStoredShare(value: unknown): SharedTrip {
  if (value === null || value === undefined) return { ok: false, problem: 'not_found' };
  if (JSON.stringify(value).length > MAX_STORED_LENGTH) return { ok: false, problem: 'too_large' };
  const itinerary = readSharedTrip(value);
  return itinerary ? accept(itinerary) : { ok: false, problem: 'damaged' };
}
