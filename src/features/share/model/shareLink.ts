/** A link that carries the whole plan, and exactly what whoever opens it will get. */

import type { Itinerary } from '../../../../shared/schemas.ts';
import { packSharePayload, type ShareOptions } from '../../../../shared/share.ts';
import { shareableTrip } from './shareable.ts';
import { readLinkPayload, readStoredShare } from './sharedTrip.ts';

/** Discord takes this many characters in one message, and Telegram 4,096. */
export const LONG_LINK_LENGTH = 2000;

export type ShareLink =
  | { status: 'ready'; url: string; shared: Itinerary }
  /** No link can carry it. `shared` is what a file holds, and a short link where that `fits`. */
  | { status: 'too_large'; shared: Itinerary; fits: boolean };

export async function buildShareLink(
  trip: Itinerary,
  options: ShareOptions,
  origin: string,
): Promise<ShareLink> {
  const redacted = shareableTrip(trip, options);
  const payload = await packSharePayload(redacted);
  // Read back the way the recipient's browser will: the preview is then the link itself, and a
  // link that browser would refuse is never offered.
  const read = await readLinkPayload(payload);
  return read.ok
    ? { status: 'ready', url: `${origin}/s#${payload}`, shared: read.itinerary }
    : { status: 'too_large', shared: redacted, fits: readStoredShare(redacted).ok };
}
