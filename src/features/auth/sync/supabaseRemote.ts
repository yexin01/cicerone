/**
 * The cloud in Supabase (`supabase/migrations`). Row-level security limits every query to the
 * signed-in account; the `user_id` filters are there for the index and as a second guard.
 */

import { z } from 'zod';
import type { SupabaseClient } from '../client.ts';
import { RemoteError } from './remote.ts';
import type { RemoteStore, TripDoc, TripRow, TripUpload } from './remote.ts';

const PAGE = 1000;
const INDEX_COLUMNS = 'id, client_id, updated_at, deleted_at, archived, schema_version, share_token';
const DOC_COLUMNS = `${INDEX_COLUMNS}, destination, trip_data, created_at`;

const RowSchema = z.object({
  id: z.coerce.string(),
  client_id: z.string().nullable().catch(null),
  updated_at: z.string(),
  deleted_at: z.string().nullable().catch(null),
  archived: z.boolean().catch(false),
  schema_version: z.number().catch(1),
  share_token: z.string().nullable().catch(null),
});
const DocSchema = RowSchema.extend({
  destination: z.string().catch(''),
  trip_data: z.unknown(),
  created_at: z.string().nullable().catch(null),
});
const VersionSchema = z.object({ updated_at: z.string() });

const rowOf = (row: z.infer<typeof RowSchema>): TripRow => ({
  rowId: row.id,
  clientId: row.client_id,
  version: row.updated_at,
  deletedAt: row.deleted_at,
  archived: row.archived,
  schemaVersion: row.schema_version,
  shareToken: row.share_token,
});

interface Answer {
  data: unknown;
  error: { message: string; code?: string } | null;
  status: number;
  count?: number | null;
}

/** Missing tables, columns, functions: the migrations have not been applied. */
const SETUP_CODES = new Set(['42P01', '42703', 'PGRST202', 'PGRST204', 'PGRST205']);

export function remoteError({ error, status }: Pick<Answer, 'error' | 'status'>): RemoteError {
  const code = error?.code ?? '';
  // No answer at all: offline, blocked, or timed out.
  if (status === 0) return new RemoteError('offline', 'Could not reach the server.');
  if (status === 401 || code === 'PGRST301' || code === 'PGRST303') {
    return new RemoteError('auth', 'Your sign-in has expired. Sign in again.');
  }
  if (SETUP_CODES.has(code) || (code === '42501' && /permission denied/i.test(error!.message))) {
    return new RemoteError('setup', 'Cloud storage is not set up on this server yet.');
  }
  if (status === 408 || status === 429 || status >= 500) {
    return new RemoteError('server', 'The server is busy. Trying again shortly.');
  }
  return new RemoteError('rejected', 'The server did not accept this.');
}

/** A unique key is taken: someone else created the row first. */
const isTaken = (answer: Answer) => answer.error?.code === '23505';

function unwrap(answer: Answer): unknown {
  if (answer.error) throw remoteError(answer);
  return answer.data;
}

/** The version of the row a write returned, or `null` when no row matched. */
function written(answer: Answer): string | null {
  const [row] = z.array(VersionSchema).parse(unwrap(answer));
  return row?.updated_at ?? null;
}

const content = (upload: TripUpload) => ({
  destination: upload.destination,
  trip_data: upload.data,
  archived: upload.archived,
  schema_version: upload.data.schemaVersion,
  deleted_at: null,
});

export function createSupabaseRemote(
  client: SupabaseClient,
  userId: string,
  signal?: AbortSignal,
): RemoteStore {
  const stop = signal ?? new AbortController().signal;
  const travels = () => client.from('travels');
  const profiles = () => client.from('profiles');

  return {
    async listTrips() {
      const rows: TripRow[] = [];
      for (;;) {
        const answer = await travels()
          .select(INDEX_COLUMNS, { count: 'exact' })
          .eq('user_id', userId)
          .order('id')
          .range(rows.length, rows.length + PAGE - 1)
          .abortSignal(stop);
        const page = z.array(RowSchema).parse(unwrap(answer));
        rows.push(...page.map(rowOf));
        // The server may return fewer rows than asked for, so the total decides.
        if (page.length === 0 || rows.length >= (answer.count ?? 0)) return rows;
      }
    },

    async getTrips(rowIds) {
      const answer = await travels()
        .select(DOC_COLUMNS)
        .eq('user_id', userId)
        .in('id', rowIds)
        .abortSignal(stop);
      return z
        .array(DocSchema)
        .parse(unwrap(answer))
        .map((row): TripDoc => ({
          ...rowOf(row),
          destination: row.destination,
          data: row.trip_data,
          createdAt: row.created_at,
        }));
    },

    async insertTrip(rowId, clientId, upload) {
      const answer = await travels()
        .insert({ id: rowId, user_id: userId, client_id: clientId, ...content(upload) })
        .select('updated_at')
        .abortSignal(stop);
      return isTaken(answer) ? null : written(answer);
    },

    async updateTrip(rowId, version, upload) {
      return written(
        await travels()
          .update(content(upload))
          .eq('user_id', userId)
          .eq('id', rowId)
          .eq('updated_at', version)
          .select('updated_at')
          .abortSignal(stop),
      );
    },

    async deleteTrip(rowId, version, deletedAt) {
      return written(
        await travels()
          .update({
            deleted_at: deletedAt,
            trip_data: {},
            destination: '',
            archived: false,
            share_token: null,
            share_data: null,
          })
          .eq('user_id', userId)
          .eq('id', rowId)
          .eq('updated_at', version)
          .select('updated_at')
          .abortSignal(stop),
      );
    },

    async getProfile() {
      const answer = await profiles().select('data, updated_at').eq('user_id', userId).abortSignal(stop);
      const [row] = z.array(VersionSchema.extend({ data: z.unknown() })).parse(unwrap(answer));
      return row ? { data: row.data, version: row.updated_at } : null;
    },

    async insertProfile(profile) {
      const answer = await profiles()
        .insert({ user_id: userId, data: profile })
        .select('updated_at')
        .abortSignal(stop);
      return isTaken(answer) ? null : written(answer);
    },

    async updateProfile(version, profile) {
      return written(
        await profiles()
          .update({ data: profile })
          .eq('user_id', userId)
          .eq('updated_at', version)
          .select('updated_at')
          .abortSignal(stop),
      );
    },

    async purge() {
      unwrap(await travels().delete().eq('user_id', userId).abortSignal(stop));
      const answer = await profiles().delete().eq('user_id', userId).abortSignal(stop);
      // A project that never ran the profiles migration has nothing to delete there.
      if (answer.error && remoteError(answer).kind !== 'setup') throw remoteError(answer);
    },
  };
}
