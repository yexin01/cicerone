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
/** What the table had before the migrations. The first version set `created_at` on every save. */
const FIRST_INDEX_COLUMNS = 'id, created_at';
const FIRST_DOC_COLUMNS = `${FIRST_INDEX_COLUMNS}, destination, trip_data`;

const RowSchema = z.object({
  id: z.coerce.string(),
  client_id: z.string().nullable().catch(null),
  updated_at: z.string(),
  deleted_at: z.string().nullable().catch(null),
  archived: z.boolean().catch(false),
  schema_version: z.number().catch(1),
  share_token: z.string().nullable().catch(null),
});
const ContentSchema = z.object({
  destination: z.string().catch(''),
  trip_data: z.unknown(),
  created_at: z.string().nullable().catch(null),
});
const DocSchema = RowSchema.extend(ContentSchema.shape);
/** A row of the first version, as the current one would list it. */
const FirstRowSchema = z
  .looseObject({ created_at: z.string().nullable().catch(null) })
  .transform((row) => ({ ...row, updated_at: `first:${row.created_at ?? ''}` }));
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

const MISSING_COLUMN = '42703';
/** Missing tables, columns, functions: the migrations have not been applied. */
const SETUP_CODES = new Set(['42P01', MISSING_COLUMN, 'PGRST202', 'PGRST204', 'PGRST205']);
/** The database takes no writes at the moment, as when a project has filled its disk. */
const READ_ONLY = '25006';
/** Raised by `supabase/migrations/..._limits.sql`. */
const ACCOUNT_FULL = 'PT403';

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
  if (status === 413) {
    return new RemoteError('rejected', 'This trip is too large to keep in your account.', 'size');
  }
  if (code === ACCOUNT_FULL) {
    return new RemoteError('rejected', 'Your account is full. Delete trips you no longer need.', 'space');
  }
  // Only the database, whose refusals carry a code, says no for good. A page from anything else on
  // the way is not about this trip.
  const refused = status < 500 && code !== '' && code !== READ_ONLY;
  if (!refused || status === 408 || status === 429) {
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
  const profiles = () => client.from('traveler_profiles');
  /** The migrations have not been run on this project yet. */
  let first = false;
  /** Rows of either table in the current form. */
  const read = (data: unknown) => (first ? z.array(FirstRowSchema).parse(data) : data);

  return {
    readOnly: () => first,

    async listTrips() {
      const rows: TripRow[] = [];
      first = false;
      for (;;) {
        const answer = await travels()
          .select(first ? FIRST_INDEX_COLUMNS : INDEX_COLUMNS, { count: 'exact' })
          .eq('user_id', userId)
          .order('id')
          .range(rows.length, rows.length + PAGE - 1)
          .abortSignal(stop);
        // Trips saved with the first version stay within reach until the table is updated.
        if (!first && answer.error?.code === MISSING_COLUMN) {
          first = true;
          continue;
        }
        const page = z.array(RowSchema).parse(read(unwrap(answer)));
        rows.push(...page.map(rowOf));
        // The server may return fewer rows than asked for, so the total decides.
        if (page.length === 0 || rows.length >= (answer.count ?? 0)) return rows;
      }
    },

    async getTrips(rowIds) {
      const answer = await travels()
        .select(first ? FIRST_DOC_COLUMNS : DOC_COLUMNS)
        .eq('user_id', userId)
        .in('id', rowIds)
        .abortSignal(stop);
      return z
        .array(DocSchema)
        .parse(read(unwrap(answer)))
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
      // Without a policy that allows it, the database deletes nothing and does not say so.
      const left = await travels()
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .abortSignal(stop);
      unwrap(left);
      if (left.count) throw new RemoteError('setup', 'This server does not allow deleting trips.');
      const answer = await profiles().delete().eq('user_id', userId).abortSignal(stop);
      // A project that never ran the profiles migration has nothing to delete there.
      if (answer.error && remoteError(answer).kind !== 'setup') throw remoteError(answer);
    },
  };
}
