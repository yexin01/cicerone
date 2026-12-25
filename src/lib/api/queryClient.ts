/**
 * The query cache lives in memory only. Never add a persister: provider terms forbid storing place
 * content, routes and grounded answers.
 */

import { QueryClient } from '@tanstack/react-query';
import { isApiError } from './errors.ts';

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: (failures, error) => failures < 2 && isApiError(error) && error.retryable,
      },
      mutations: { retry: false },
    },
  });
}
