/**
 * The Supabase client, fetched only when this server has accounts configured: nothing else in the
 * app imports the library, so it stays out of the bundle everyone downloads.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

export type { SupabaseClient };

export interface SupabaseConfig {
  url: string;
  anonKey: string;
}

const REQUEST_TIMEOUT_MS = 20_000;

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
      // Retrying is the sync's job, with backoff.
      db: { retry: false, timeout: REQUEST_TIMEOUT_MS },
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
