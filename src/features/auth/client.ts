/**
 * The Supabase client, fetched only when this server has accounts configured: nothing else in the
 * app imports the library, so it stays out of the bundle everyone downloads.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { createDeadline } from '../../lib/api/request.ts';

export type { SupabaseClient };

export interface SupabaseConfig {
  url: string;
  anonKey: string;
}

const REQUEST_TIMEOUT_MS = 30_000;

/**
 * A `fetch` whose limit covers the whole answer. The library waits without one while signing in or
 * renewing a session, and only for the first byte otherwise; an answer that stops halfway would hold
 * up the sync, and with it every other tab, for as long as this one is open.
 */
export const boundedFetch =
  (timeoutMs: number): typeof fetch =>
  async (input, init) => {
    const deadline = createDeadline(init?.signal ?? undefined, timeoutMs);
    try {
      const response = await fetch(input, { ...init, signal: deadline.signal });
      return new Response(response.body && (await response.arrayBuffer()), response);
    } finally {
      deadline.dispose();
    }
  };

/**
 * Without a session, or while it cannot be renewed, the library signs requests with the public key. The
 * tables then look empty, as if everything in the account had been deleted. Such a request fails here
 * instead, like one without a connection.
 */
export const signedFetch =
  (publicKey: string, send: typeof fetch): typeof fetch =>
  (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    const table = pathname.includes('/rest/v1/') && !pathname.includes('/rest/v1/rpc/');
    const stranger = `Bearer ${publicKey}`;
    const bearer = new Headers(init?.headers).get('Authorization') ?? stranger;
    if (table && bearer === stranger) return Promise.reject(new TypeError('No session.'));
    return send(input, init);
  };

let cached: { key: string; client: Promise<SupabaseClient> } | null = null;

export function loadSupabase({ url, anonKey }: SupabaseConfig): Promise<SupabaseClient> {
  const key = `${url}\n${anonKey}`;
  if (cached?.key === key) return cached.client;
  const client = import('@supabase/supabase-js').then(({ createClient }) =>
    createClient(url, anonKey, {
      auth: {
        flowType: 'pkce',
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
      global: { fetch: signedFetch(anonKey, boundedFetch(REQUEST_TIMEOUT_MS)) },
      // Retrying is the sync's job, with backoff.
      db: { retry: false },
    }),
  );
  cached = { key, client };
  // Offline while fetching the library: allow another try later.
  client.catch(() => {
    if (cached?.client === client) cached = null;
  });
  return client;
}

/** For tests. */
export function resetSupabase(): void {
  cached = null;
}
