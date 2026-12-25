/**
 * The caching rule of the open-data lookups: an answer is kept for long, a failure only briefly, and
 * a failing upstream yields the fallback instead of an error. Cancellation is the one thing that does
 * throw, at once, even for a caller that joined somebody else's request.
 */
import { abortedError, throwIfAborted } from '../../lib/errors.ts';
import type { Cache, Logger } from '../../types.ts';

export interface LookupOptions<T> {
  key: string;
  ttlSeconds: number;
  failureTtlSeconds: number;
  fallback: T;
  /** Short name for the log line, e.g. `wikivoyage.guide`. */
  label: string;
  signal?: AbortSignal;
}

interface Entry<T> {
  ok: boolean;
  value: T;
}

function isAbort(err: unknown): boolean {
  return (
    err instanceof Error && (err.name === 'AbortError' || (err as { code?: unknown }).code === 'aborted')
  );
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortedError(signal.reason));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export async function cachedLookup<T>(
  deps: { cache: Cache; logger: Logger },
  opts: LookupOptions<T>,
  load: () => Promise<T>,
): Promise<T> {
  const { key, ttlSeconds, failureTtlSeconds, fallback, label, signal } = opts;
  throwIfAborted(signal);
  let computed = false;
  const work = deps.cache
    .wrap<Entry<T>>(key, failureTtlSeconds, async () => {
      computed = true;
      try {
        return { ok: true, value: await load() };
      } catch (err) {
        if (signal?.aborted || isAbort(err)) throw abortedError(err);
        deps.logger.warn('lookup failed', { label, error: err });
        return { ok: false, value: fallback };
      }
    })
    .then(async (entry) => {
      // `wrap` stored it for the failure period; a real answer is kept longer
      if (computed && entry.ok) await deps.cache.set(key, entry, ttlSeconds);
      return entry;
    });
  const entry = await untilAborted(work, signal);
  // cached values are shared, and callers are free to sort or edit what they get
  return structuredClone(entry.value);
}
