/**
 * The planner's structured model calls. The provider already repairs a malformed reply, so nothing
 * here asks again; each call gets a deadline, and a failure is worded so the traveler can act on it.
 */
import { AppError, throwIfAborted, toAppError } from '../../lib/errors.ts';
import { LlmError, type LlmObjectRequest, type LlmObjectResult, type LlmProvider } from '../../types.ts';
import { withDeadline } from './async.ts';

/** The shared error mapping words the rest: the provider says what happened and who can mend it. */
export function planError(err: unknown): unknown {
  // our own deadline, which the traveler need not tell from the provider's
  if (err instanceof AppError && err.code === 'timeout') return new LlmError('timeout', err.message);
  return err;
}

/** After a failure like this, further calls of the same request would only fail and cost time. */
export function modelUnavailable(err: unknown): boolean {
  const { code, retryable } = toAppError(err);
  return code === 'llm_not_configured' || (!retryable && ['rate_limited', 'upstream_error'].includes(code));
}

export async function askModel<T>(
  llm: LlmProvider,
  request: Omit<LlmObjectRequest<T>, 'signal'>,
  ms: number,
  signal: AbortSignal,
): Promise<LlmObjectResult<T>> {
  try {
    return await withDeadline((s) => llm.generateObject({ ...request, signal: s, budgetMs: ms }), ms, signal);
  } catch (err) {
    // whatever the provider threw on a cancelled request, it is a cancellation
    throwIfAborted(signal);
    throw planError(err);
  }
}
