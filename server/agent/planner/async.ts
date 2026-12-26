/** Time budgets and failure tolerance for calls that leave the process. */
import { abortedError, AppError, throwIfAborted } from '../../lib/errors.ts';
import type { Limits } from './limits.ts';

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
        const late = new AppError('timeout', 'This step took too long.');
        // the callee can tell a time limit from a traveler who left
        controller.abort(late);
        reject(late);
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

/** What one more piece of work may take: at most `cap`, and leaving `after` for what follows it. */
export type Within = (cap: number, after?: number) => number;

/** The time a whole run has, shared by its stages. */
export function runClock(ms: number): Within {
  const clock = stageClock(ms);
  return (cap, after = 0) => Math.max(0, clock.left(cap + after) - after);
}

/**
 * A time budget that only runs while a call is in flight: a slow model between two lookups must not
 * use up the time the lookups have.
 */
export function busyClock(budget: () => number) {
  let used = 0;
  let running = 0;
  let since = 0;
  const spent = () => used + (running > 0 ? Date.now() - since : 0);
  return {
    left: (cap: number) => Math.max(0, Math.min(cap, budget() - spent())),
    expired: () => spent() >= budget(),
    async run<T>(work: () => Promise<T>): Promise<T> {
      if (running++ === 0) since = Date.now();
      try {
        return await work();
      } finally {
        if (--running === 0) used += Date.now() - since;
      }
    },
  };
}

/** What the lookups of one run share. */
export interface LookupOptions {
  limits: Limits;
  signal: AbortSignal;
  languageCode?: string;
  /** What the run still has for lookups, if it has a limit of its own. */
  left?: () => number;
}
