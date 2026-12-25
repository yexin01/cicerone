/** Time budgets and failure tolerance for calls that leave the process. */
import { abortedError, AppError, throwIfAborted } from '../../lib/errors.ts';

/**
 * Runs `work` with its own signal and gives up after `ms`, or as soon as `parent` aborts, even when
 * the callee ignores the signal. A late result or rejection of the abandoned call is discarded.
 */
export async function withDeadline<T>(
  work: (signal: AbortSignal) => Promise<T>,
  ms: number,
  parent: AbortSignal,
): Promise<T> {
  throwIfAborted(parent);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const stop = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => {
        controller.abort();
        reject(new AppError('timeout', 'This step took too long.'));
      },
      Math.max(0, ms),
    );
    onAbort = () => {
      controller.abort();
      reject(abortedError(parent.reason));
    };
    parent.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([work(controller.signal), stop]);
  } finally {
    clearTimeout(timer);
    if (onAbort) parent.removeEventListener('abort', onAbort);
  }
}

export type Attempt<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** Like `withDeadline`, but a failure is a value. A cancelled request still throws. */
export async function attempt<T>(
  work: (signal: AbortSignal) => Promise<T>,
  ms: number,
  parent: AbortSignal,
): Promise<Attempt<T>> {
  try {
    return { ok: true, value: await withDeadline(work, ms, parent) };
  } catch (error) {
    throwIfAborted(parent);
    return { ok: false, error };
  }
}

/** `attempt` for data the plan can do without. */
export async function tolerate<T>(
  work: (signal: AbortSignal) => Promise<T>,
  fallback: T,
  ms: number,
  parent: AbortSignal,
): Promise<T> {
  const result = await attempt(work, ms, parent);
  return result.ok ? result.value : fallback;
}

/** A shared deadline for a stage: `left(cap)` is what one more call may still take. */
export function stageClock(ms: number): { left: (cap: number) => number; expired: () => boolean } {
  const end = Date.now() + ms;
  return {
    left: (cap) => Math.max(0, Math.min(cap, end - Date.now())),
    expired: () => Date.now() >= end,
  };
}
