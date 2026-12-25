import { useEffect, useMemo } from 'react';
import { useCapabilities } from '../../lib/config.ts';
import { startAuth, useAuthStore } from './authStore.ts';
import type { SupabaseConfig } from './client.ts';

export interface Session {
  status: 'loading' | 'signed-out' | 'signed-in';
  user: { id: string; email?: string } | null;
}

/** The Supabase project of this server, once known to have accounts. Starts the sign-in client. */
export function useSupabaseConfig(): SupabaseConfig | null {
  const { cloud, supabase } = useCapabilities();
  const url = cloud ? supabase?.url : undefined;
  const anonKey = cloud ? supabase?.anonKey : undefined;
  const config = useMemo(() => (url && anonKey ? { url, anonKey } : null), [url, anonKey]);
  useEffect(() => {
    // A failure is recorded in the store (`unavailable`).
    if (config) startAuth(config).catch(() => {});
  }, [config]);
  return config;
}

export function useSession(): Session {
  const { status: configStatus, cloud } = useCapabilities();
  useSupabaseConfig();
  const status = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);
  return useMemo<Session>(() => {
    if (configStatus === 'loading') return { status: 'loading', user: null };
    if (!cloud) return { status: 'signed-out', user: null };
    return {
      status,
      user: user ? { id: user.id, ...(user.email ? { email: user.email } : {}) } : null,
    };
  }, [configStatus, cloud, status, user]);
}
