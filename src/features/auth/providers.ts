/**
 * Sign-in with another account. A button is shown only for providers the project has turned on,
 * which the auth service tells anyone who has the publishable key.
 */

import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import type { SupabaseConfig } from './client.ts';

/** The providers this app offers, in the order shown. */
export const OAUTH_PROVIDERS = [
  { id: 'google', label: 'Continue with Google' },
  { id: 'apple', label: 'Continue with Apple' },
  { id: 'github', label: 'Continue with GitHub' },
] as const;
export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];

const SettingsSchema = z.object({ external: z.record(z.string(), z.unknown()) });

async function fetchProviders(config: SupabaseConfig, signal: AbortSignal): Promise<OAuthProvider[]> {
  const response = await fetch(`${config.url.replace(/\/+$/, '')}/auth/v1/settings`, {
    headers: { apikey: config.anonKey },
    signal,
  });
  if (!response.ok) throw new Error(`Auth settings: ${response.status}`);
  const { external } = SettingsSchema.parse(await response.json());
  return OAUTH_PROVIDERS.filter((provider) => external[provider.id] === true);
}

/** Empty while unknown: signing in by email always works. */
export function useOAuthProviders(config: SupabaseConfig | null): OAuthProvider[] {
  const { data } = useQuery({
    queryKey: ['auth-providers', config?.url],
    queryFn: ({ signal }) => fetchProviders(config!, signal),
    enabled: config !== null,
    staleTime: 10 * 60_000,
    retry: 1,
  });
  return data ?? [];
}
