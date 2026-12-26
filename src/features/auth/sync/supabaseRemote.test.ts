/** The remote against the real client library, with the HTTP answers PostgREST gives. */

import { loadSupabase } from '../client.ts';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { sampleItinerary, setupMswServer } from '../../../test/msw/server.ts';
import { RemoteError } from './remote.ts';
import { createSupabaseRemote, remoteError } from './supabaseRemote.ts';

const server = setupMswServer();
const TRAVELS = 'https://project.example/rest/v1/travels';
const PROFILES = 'https://project.example/rest/v1/traveler_profiles';
const VERSION = '2026-01-01T00:00:01.000123+00:00';

// Built the way the app builds it, for somebody who is signed in.
const SESSION = 'sb-project-auth-token';
const client = await loadSupabase({ url: 'https://project.example', anonKey: 'anon-key' });
const remote = () => createSupabaseRemote(client, 'user-a');

beforeEach(() => {
  const session = {
    access_token: 'token-a',
    refresh_token: 'r',
    token_type: 'bearer',
    user: { id: 'user-a' },
  };
  const expires_at = Math.floor(Date.now() / 1000) + 3600;
  localStorage.setItem(SESSION, JSON.stringify({ ...session, expires_in: 3600, expires_at }));
});

const row = (id: string) => ({
  id,
  client_id: `trip-${id}`,
  updated_at: VERSION,
  deleted_at: null,
  archived: false,
  schema_version: 2,
});

const upload = { destination: 'Florence', data: sampleItinerary(), archived: false };

const refusal = (status: number, code: string, message = 'no') =>
  HttpResponse.json({ code, message, details: null, hint: null }, { status });

const failureKind = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (cause: unknown) => cause,
  );
  expect(error).toBeInstanceOf(RemoteError);
  return (error as RemoteError).kind;
};

describe('reading', () => {
  it('lists every row of this account, page by page', async () => {
    const asked: URL[] = [];
    server.use(
      http.get(TRAVELS, ({ request }) => {
        const url = new URL(request.url);
        asked.push(url);
        const from = Number(url.searchParams.get('offset') ?? 0);
        // A server that returns one row at a time, whatever was asked for.
        return HttpResponse.json([row(String(from + 1))], {
          headers: { 'content-range': `${from}-${from}/2` },
        });
      }),
    );
    const rows = await remote().listTrips();
    expect(rows.map((r) => r.rowId)).toEqual(['1', '2']);
    expect(rows[0]).toMatchObject({ clientId: 'trip-1', version: VERSION, schemaVersion: 2 });
    expect(asked).toHaveLength(2);
    expect(asked[0]!.searchParams.get('user_id')).toBe('eq.user-a');
  });

  it('does not take the empty list a stranger gets for this account', async () => {
    server.use(http.get(TRAVELS, () => HttpResponse.json([], { headers: { 'content-range': '*/0' } })));
    await expect(remote().listTrips()).resolves.toEqual([]);
    // Signed out in another tab, or the session cannot be renewed just now.
    localStorage.removeItem(SESSION);
    expect(await failureKind(remote().listTrips())).toBe('offline');
  });

  it('accepts rows the first version of the app wrote', async () => {
    server.use(
      http.get(TRAVELS, () =>
        HttpResponse.json([{ id: 17, updated_at: VERSION, trip_data: { days: [] }, destination: null }]),
      ),
    );
    const [doc] = await remote().getTrips(['17']);
    expect(doc).toMatchObject({ rowId: '17', clientId: null, destination: '', schemaVersion: 1 });
  });
});

describe('the table of the first version', () => {
  /** As PostgREST answers while the new columns are missing. */
  const old = (rows: Record<string, unknown>[]) =>
    http.get(TRAVELS, ({ request }) => {
      const columns = new URL(request.url).searchParams.get('select')!;
      if (/client_id|updated_at/.test(columns)) {
        return refusal(400, '42703', 'column travels.client_id does not exist');
      }
      const picked = rows.map((r) =>
        Object.fromEntries(columns.split(',').map((c) => [c.trim(), r[c.trim()]])),
      );
      return HttpResponse.json(picked, {
        headers: { 'content-range': `0-${rows.length - 1}/${rows.length}` },
      });
    });
  const saved = { id: 1765637000001, user_id: 'user-a', destination: 'Rome', trip_data: { days: [] } };

  it('can be read, and says that nothing may be written to it', async () => {
    server.use(old([{ ...saved, created_at: VERSION }]));
    const cloud = remote();
    const [row] = await cloud.listTrips();
    expect(cloud.readOnly?.()).toBe(true);
    expect(row).toMatchObject({ rowId: '1765637000001', clientId: null, deletedAt: null, schemaVersion: 1 });
    const [doc] = await cloud.getTrips([row!.rowId]);
    expect(doc).toMatchObject({ destination: 'Rome', data: { days: [] }, createdAt: VERSION });
    expect(doc!.version).toBe(row!.version);
  });

  it('is left behind as soon as the migrations have been run', async () => {
    server.use(old([]));
    const cloud = remote();
    await cloud.listTrips();
    server.use(
      http.get(TRAVELS, () => HttpResponse.json([row('1')], { headers: { 'content-range': '0-0/1' } })),
    );
    await expect(cloud.listTrips()).resolves.toMatchObject([{ clientId: 'trip-1', version: VERSION }]);
    expect(cloud.readOnly?.()).toBe(false);
  });
});

describe('writing', () => {
  it('inserts for this account and returns the version', async () => {
    let sent: Record<string, unknown> = {};
    server.use(
      http.post(TRAVELS, async ({ request }) => {
        sent = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json([{ updated_at: VERSION }], { status: 201 });
      }),
    );
    await expect(remote().insertTrip('row-1', 'trip-1', upload)).resolves.toBe(VERSION);
    expect(sent).toMatchObject({
      id: 'row-1',
      user_id: 'user-a',
      client_id: 'trip-1',
      destination: 'Florence',
      schema_version: 2,
      deleted_at: null,
    });
  });

  it('says so when another browser created the row first', async () => {
    server.use(http.post(TRAVELS, () => refusal(409, '23505', 'duplicate key')));
    await expect(remote().insertTrip('row-1', 'trip-1', upload)).resolves.toBeNull();
  });

  it('writes only over the version it has seen', async () => {
    let asked = new URL(TRAVELS);
    server.use(
      http.patch(TRAVELS, ({ request }) => {
        asked = new URL(request.url);
        return HttpResponse.json([]);
      }),
    );
    await expect(remote().updateTrip('row-1', VERSION, upload)).resolves.toBeNull();
    expect(asked.searchParams.get('updated_at')).toBe(`eq.${VERSION}`);
    expect(asked.searchParams.get('user_id')).toBe('eq.user-a');
    expect(asked.searchParams.get('id')).toBe('eq.row-1');
  });

  it('leaves nothing of a deleted trip but the marker', async () => {
    let sent: unknown;
    server.use(
      http.patch(TRAVELS, async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json([{ updated_at: VERSION }]);
      }),
    );
    await remote().deleteTrip('row-1', VERSION, '2026-02-02T00:00:00.000Z');
    expect(sent).toEqual({
      deleted_at: '2026-02-02T00:00:00.000Z',
      trip_data: {},
      destination: '',
      archived: false,
      share_token: null,
      share_data: null,
    });
  });

  const left = (rows: number) =>
    http.head(
      TRAVELS,
      () => new HttpResponse(null, { headers: { 'content-range': rows ? `0-0/${rows}` : '*/0' } }),
    );

  it('removes all of the account, also where there is no profiles table', async () => {
    const deleted: string[] = [];
    server.use(
      http.delete(TRAVELS, ({ request }) => {
        deleted.push(new URL(request.url).search);
        return new HttpResponse(null, { status: 204 });
      }),
      http.delete(PROFILES, () => refusal(404, 'PGRST205', 'no such table')),
      left(0),
    );
    await remote().purge();
    expect(deleted).toEqual(['?user_id=eq.user-a']);
  });

  it('does not take rows it may not delete for deleted ones', async () => {
    // Without a policy for deleting, the database removes nothing and reports success.
    server.use(
      http.delete(TRAVELS, () => new HttpResponse(null, { status: 204 })),
      http.delete(PROFILES, () => new HttpResponse(null, { status: 204 })),
      left(3),
    );
    await expect(failureKind(remote().purge())).resolves.toBe('setup');
  });
});

describe('failures', () => {
  it.each([
    [401, 'PGRST301', 'JWT expired', 'auth'],
    [404, '42P01', 'relation "travels" does not exist', 'setup'],
    [400, '42703', 'column travels.created_at does not exist', 'setup'],
    [403, '42501', 'permission denied for table travels', 'setup'],
    [403, '42501', 'new row violates row-level security policy', 'rejected'],
    [429, '', 'slow down', 'server'],
    [503, '', 'unavailable', 'server'],
    [400, '22P02', 'invalid input', 'rejected'],
    [413, '', 'too large', 'rejected'],
    [413, 'PT413', 'This trip is too large to store.', 'rejected'],
    [403, 'PT403', 'This account is full.', 'rejected'],
    [405, '25006', 'cannot execute INSERT in a read-only transaction', 'server'],
  ] as const)('%i %s is reported as %s', async (status, code, message, kind) => {
    server.use(http.get(TRAVELS, () => refusal(status, code, message)));
    await expect(failureKind(remote().listTrips())).resolves.toBe(kind);
  });

  it('says what can be done about a refusal', async () => {
    const why = (status: number, code: string) =>
      remoteError({ error: { code, message: '' }, status }).refusal;
    expect([why(413, ''), why(413, 'PT413'), why(403, 'PT403'), why(400, '22P02')]).toEqual([
      'size',
      'size',
      'space',
      undefined,
    ]);
  });

  it.each([200, 403])('does not take a page from something in between (%i) for a refusal', async (status) => {
    // A refusal is final until the trip is edited: only the database itself may give one.
    server.use(http.post(TRAVELS, () => HttpResponse.html('<h1>Welcome to our Wi-Fi</h1>', { status })));
    await expect(failureKind(remote().insertTrip('row-1', 'trip-1', upload))).resolves.toBe('server');
  });

  it('treats no answer as being offline', async () => {
    server.use(http.get(TRAVELS, () => HttpResponse.error()));
    await expect(failureKind(remote().listTrips())).resolves.toBe('offline');
  });

  it('does not take a failed profile read for an empty one', async () => {
    server.use(http.get(PROFILES, () => refusal(500, '', 'boom')));
    await expect(failureKind(remote().getProfile())).resolves.toBe('server');
  });
});
