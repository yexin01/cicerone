/** Time budgets: a slow or silent source must never hold up the whole answer. */
import { abortedError, AppError, toAppError } from '../../lib/errors.ts';
import type { Logger } from '../../types.ts';

/**
 * Runs `work` for at most `ms`. Rejects on the deadline or when `parent` aborts, even if `work`
 * ignores the signal it was given.
 */
export async function withDeadline<T>(
  ms: number,
  parent: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (parent.aborted) throw abortedError(parent.reason);
  const controller = new AbortController();
  let release = () => {};
  const cut = new Promise<never>((_, reject) => {
    const stop = (error: AppError) => {
      controller.abort(error);
      reject(error);
    };
    const onAbort = () => stop(abortedError(parent.reason));
    const timer = setTimeout(() => stop(new AppError('timeout', 'The request took too long.')), ms);
    parent.addEventListener('abort', onAbort, { once: true });
    release = () => {
      clearTimeout(timer);
      parent.removeEventListener('abort', onAbort);
    };
  });
  try {
    return await Promise.race([Promise.resolve().then(() => work(controller.signal)), cut]);
  } finally {
    release();
  }
}

/**
 * An optional source: `undefined` when it fails, is too slow or the caller has left. It never
 * rejects, so parallel lookups cannot leave unhandled rejections behind; callers check the signal
 * themselves before going on.
 */
export async function attempt<T>(
  logger: Logger,
  source: string,
  ms: number,
  signal: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> {
  if (signal.aborted) return undefined;
  try {
    return await withDeadline(ms, signal, work);
  } catch (err) {
    // the code only: upstream messages can carry search text and keys
    if (!signal.aborted) logger.warn('destination source failed', { source, code: toAppError(err).code });
    return undefined;
  }
}
