/** Isolation between tests: the data layer keeps state in module-level stores. */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { setAuthTokenProvider } from '../../lib/api/client.ts';
import { resetConfigSnapshot } from '../../lib/config.ts';
import { resetGenerationStore } from '../../lib/stores/generation.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { resetUiStore } from '../../lib/stores/ui.ts';
import { resetHydration } from '../../lib/trip/hydrate.ts';
import { resetLegSync } from '../../lib/trip/legSync.ts';

/** Empties the browser's storage and every store. Call in `beforeEach`. */
export function resetDataLayer(): void {
  resetGenerationStore();
  resetHydration();
  resetLegSync();
  localStorage.clear();
  sessionStorage.clear();
  useTripsStore.getState().rehydrate();
  useProfileStore.getState().rehydrate();
  resetUiStore();
  resetConfigSnapshot();
  setAuthTokenProvider(null);
}

/** No retries, nothing kept between tests. */
export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
}

/** `renderHook(..., { wrapper: createQueryWrapper() })` */
export function createQueryWrapper(client: QueryClient = createTestQueryClient()) {
  return function QueryWrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client }, children);
  };
}
