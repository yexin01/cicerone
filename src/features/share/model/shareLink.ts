/** A link that carries the whole plan, and exactly what whoever opens it will get. */

import type { Itinerary } from '../../../../shared/schemas.ts';
import { encodeSharePayload, type ShareOptions } from '../../../../shared/share.ts';
import { shareableTrip } from './shareable.ts';
import { readLinkPayload } from './sharedTrip.ts';

/** Some chat and mail apps cut longer links short. */
export const LONG_LINK_LENGTH = 8000;

export type ShareLink =
  | { status: 'ready'; url: string; shared: Itinerary }
  /** No link can carry it; `shared` is what a file or a short link would hold. */
  | { status: 'too_large'; shared: Itinerary };

export function buildShareLink(trip: Itinerary, options: ShareOptions, origin: string): ShareLink {
  const redacted = shareableTrip(trip, options);
  const payload = encodeSharePayload(redacted);
  // Read back the way the recipient's browser will: the preview is then the link itself, and a
  // link that browser would refuse is never offered.
  const read = readLinkPayload(payload);
  return read.ok
    ? { status: 'ready', url: `${origin}/s#${payload}`, shared: read.itinerary }
    : { status: 'too_large', shared: redacted };
}
