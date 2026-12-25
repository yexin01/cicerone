import { QueryClient } from '@tanstack/react-query';

function field(error: unknown, key: string): unknown {
  return typeof error === 'object' && error !== null ? (error as Record<string, unknown>)[key] : undefined;
}

/** At most two retries, and none for errors that say retrying cannot help. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (field(error, 'retryable') === false) return false;
  return failureCount < 2;
}

/** Honours a server's `retryAfterSeconds`, else backs off exponentially. */
export function retryDelay(attempt: number, error: unknown): number {
  const after = field(error, 'retryAfterSeconds');
  if (typeof after === 'number' && after > 0) return Math.min(after * 1000, 30_000);
  return Math.min(1000 * 2 ** attempt, 8000);
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: shouldRetry, retryDelay, refetchOnWindowFocus: false, staleTime: 30_000 },
      // mutations may cost money (LLM calls): never repeat one on its own
      mutations: { retry: false },
    },
  });
}

export const queryClient = createQueryClient();
