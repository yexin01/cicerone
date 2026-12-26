/**
 * The share backend as the rest of the app sees it: registered as soon as the server is known to have
 * accounts, so that a short link opens without a detour, with its code fetched when first used.
 */

import { useTripsStore } from '../../lib/stores/trips.ts';
import type { ShareBackend } from '../share/shareBackend.ts';
import { startAuth, useAuthStore } from './authStore.ts';
import type { SupabaseConfig } from './client.ts';
import { getSyncController, syncState } from './runtime.ts';

export function shortLinks(config: SupabaseConfig): ShareBackend {
  let loading: Promise<ShareBackend> | undefined;
  const load = () => {
    loading ??= import('./shareBackend.ts').then(
      ({ createShareBackend }) =>
        createShareBackend({
          client: () => startAuth(config),
          userId: () => useAuthStore.getState().user?.id ?? null,
          sync: () => getSyncController()?.sync() ?? Promise.resolve(false),
          trips: useTripsStore,
          state: syncState,
        }),
      (error: unknown) => {
        // Offline while fetching it: try again next time.
        loading = undefined;
        throw error;
      },
    );
    return loading;
  };
  return {
    create: async (tripId, shareable) => (await load()).create(tripId, shareable),
    revoke: async (tripId) => (await load()).revoke(tripId),
    get: async (token) => (await load()).get(token),
  };
}
