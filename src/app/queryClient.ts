import { MutationCache, QueryClient } from '@tanstack/react-query';
import { toast } from '../components/ui/toast.ts';
import { isAbortError } from '../lib/api/errors.ts';

function field(error: unknown, key: string): unknown {
  return typeof error === 'object' && error !== null ? (error as Record<string, unknown>)[key] : undefined;
}

const RETRIES = 2;
const LONGEST_WAIT_MS = 30_000;

/** The wait the server asks for, or 0. */
function askedToWait(error: unknown): number {
  const after = field(error, 'retryAfterSeconds');
  return typeof after === 'number' ? after * 1000 : 0;
}

/** At most two retries, and none for errors that say retrying cannot help, or only much later. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (field(error, 'retryable') === false) return false;
  if (askedToWait(error) > RETRIES * LONGEST_WAIT_MS) return false;
  return failureCount < RETRIES;
}

/** Honours the wait the server asks for, else backs off exponentially. */
export function retryDelay(attempt: number, error: unknown): number {
  const asked = askedToWait(error);
  return asked > 0 ? Math.min(asked, LONGEST_WAIT_MS) : Math.min(1000 * 2 ** attempt, 8000);
}

/**
 * A failed action nobody else reports gets a toast. Mutations whose screen shows the error itself
 * say so with `meta.handlesErrors`; cancelling is not an error.
 */
export function reportMutationError(error: unknown, meta: Record<string, unknown> | undefined): void {
  if (meta?.['handlesErrors'] === true || isAbortError(error)) return;
  const message = field(error, 'message');
  const code = field(error, 'code');
  toast.error(typeof message === 'string' && message ? message : 'That did not work. Please try again.', {
    id: `mutation-${typeof code === 'string' ? code : 'error'}`,
  });
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    mutationCache: new MutationCache({
      onError: (error, _variables, _context, mutation) => reportMutationError(error, mutation.meta),
    }),
    defaultOptions: {
      queries: { retry: shouldRetry, retryDelay, refetchOnWindowFocus: false, staleTime: 30_000 },
      // mutations may cost money (LLM calls): never repeat one on its own
      mutations: { retry: false },
    },
  });
}

export const queryClient = createQueryClient();
