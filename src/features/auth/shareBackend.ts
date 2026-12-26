/**
 * Short share links. The row of a shared trip holds a random token and a second, redacted copy of
 * the trip; a visitor without an account can read only that copy, and only with the token.
 */

import { z } from 'zod';
import { migrateItinerary } from '../../../shared/migrate.ts';
import { ItinerarySchema } from '../../../shared/schemas.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { sanitizeForSharing } from '../../../shared/storage.ts';
import type { ShareBackend } from '../share/shareBackend.ts';
import type { SupabaseClient } from './client.ts';
import { storable } from './sync/content.ts';
import { remoteError } from './sync/supabaseRemote.ts';
import type { TripsStore } from './sync/engine.ts';
import type { SyncStateStore } from './sync/state.ts';

export interface ShareDeps {
  client: () => Promise<SupabaseClient>;
  /** The signed-in account, if any. */
  userId: () => string | null;
  /** Sends what is waiting, so that the trip has a row. */
  sync: () => Promise<unknown>;
  trips: TripsStore;
  state: SyncStateStore;
}

const TokenSchema = z.string().uuid();
const SharedRowSchema = z.array(z.object({ share_token: z.string().nullable() }));

/** A random version 4 id. (`crypto.randomUUID` is missing on plain http.) */
function randomUuid(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const unwrap = <T extends { error: { message: string; code?: string } | null; status: number }>(
  answer: T,
): T => {
  if (answer.error) throw remoteError(answer);
  return answer;
};

export function createShareBackend(deps: ShareDeps): ShareBackend {
  const signedIn = (): string => {
    const userId = deps.userId();
    if (!userId) throw new Error('Sign in to make or remove a short link.');
    return userId;
  };

  const liveRow = (userId: string, tripId: string): string | null => {
    const links = deps.state.account(userId).trips;
    const link = Object.hasOwn(links, tripId) ? links[tripId] : undefined;
    return link?.state === 'live' ? link.rowId : null;
  };

  const setMeta = (tripId: string, rowId: string, shareToken: string | undefined) => {
    deps.trips.getState().setTripMeta(tripId, {
      cloud: {
        id: rowId,
        syncedAt: new Date().toISOString(),
        ...(shareToken ? { shareToken } : {}),
      },
    });
  };

  return {
    async create(tripId, shareable) {
      const userId = signedIn();
      let rowId = liveRow(userId, tripId);
      if (!rowId) {
        await deps.sync();
        rowId = liveRow(userId, tripId);
      }
      if (!rowId) {
        throw new Error('This trip is not in your account yet. Check the account menu, then try again.');
      }
      const travels = (await deps.client()).from('travels');
      const existing = SharedRowSchema.parse(
        unwrap(await travels.select('share_token').eq('user_id', userId).eq('id', rowId)).data,
      )[0];
      if (!existing) throw new Error('This trip is no longer in your account.');

      const copy = storable(sanitizeForSharing(shareable));
      // The database swaps a new token for one of its own, so this one is only a placeholder.
      const update = existing.share_token
        ? { share_data: copy }
        : { share_data: copy, share_token: randomUuid() };
      const answer = await (
        await deps.client()
      )
        .from('travels')
        .update(update)
        .eq('user_id', userId)
        .eq('id', rowId)
        .select('share_token');
      const token = SharedRowSchema.parse(unwrap(answer).data)[0]?.share_token;
      if (!token) throw new Error('The link could not be made. Try again.');
      setMeta(tripId, rowId, token);
      return { token, url: `${window.location.origin}/shared/${token}` };
    },

    async revoke(tripId) {
      const userId = signedIn();
      const rowId = liveRow(userId, tripId);
      const client = await deps.client();
      const cleared = { share_token: null, share_data: null };
      // By both keys: the sync bookkeeping of this browser may be older than the link.
      unwrap(await client.from('travels').update(cleared).eq('user_id', userId).eq('client_id', tripId));
      unwrap(
        await client
          .from('travels')
          .update(cleared)
          .eq('user_id', userId)
          .eq('id', rowId ?? tripId),
      );
      const meta = deps.trips.getState().meta[tripId];
      if (meta?.cloud) setMeta(tripId, meta.cloud.id, undefined);
    },

    async get(token) {
      if (!TokenSchema.safeParse(token).success) return null;
      const client = await deps.client();
      const answer = await client.rpc('get_shared_travel', { p_token: token });
      const data: unknown = unwrap(answer).data;
      if (data === null || data === undefined) return null;
      const strict = ItinerarySchema.safeParse(data);
      const trip: Itinerary | null = strict.success ? strict.data : migrateItinerary(data);
      return trip;
    },
  };
}
