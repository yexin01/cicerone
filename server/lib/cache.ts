/**
 * In-memory TTL + LRU cache. Per instance and best-effort (serverless): never the only copy of
 * anything. Cached values are shared between callers, so treat them as immutable.
 */
import type { Cache } from '../types.ts';

interface Entry {
  value: unknown;
  expiresAt: number;
}

function isAbort(err: unknown): boolean {
  return (
    err instanceof Error && (err.name === 'AbortError' || (err as { code?: unknown }).code === 'aborted')
  );
}

export function createMemoryCache(opts: { maxEntries?: number; now?: () => number } = {}): Cache {
  const { maxEntries = 2000, now = Date.now } = opts;
  // Map iteration order is insertion order, which doubles as the LRU list.
  const entries = new Map<string, Entry>();
  const inflight = new Map<string, Promise<unknown>>();

  const lookup = (key: string): Entry | undefined => {
    const entry = entries.get(key);
    if (!entry) return undefined;
    entries.delete(key);
    if (entry.expiresAt <= now()) return undefined;
    entries.set(key, entry);
    return entry;
  };

  const store = (key: string, value: unknown, ttlSeconds: number) => {
    entries.delete(key);
    if (ttlSeconds <= 0) return;
    entries.set(key, { value, expiresAt: now() + ttlSeconds * 1000 });
    for (const oldest of entries.keys()) {
      if (entries.size <= maxEntries) break;
      entries.delete(oldest);
    }
  };

  async function wrap<T>(key: string, ttlSeconds: number, compute: () => Promise<T>): Promise<T> {
    const hit = lookup(key);
    if (hit) return hit.value as T;

    const pending = inflight.get(key);
    if (pending) {
      try {
        return (await pending) as T;
      } catch (err) {
        // another caller's cancelled request must not fail this one
        if (!isAbort(err)) throw err;
        return wrap(key, ttlSeconds, compute);
      }
    }

    const computation = (async () => {
      try {
        const value = await compute();
        store(key, value, ttlSeconds);
        return value;
      } finally {
        inflight.delete(key);
      }
    })();
    inflight.set(key, computation);
    return computation;
  }

  return {
    get: <T>(key: string) => Promise.resolve(lookup(key)?.value as T | undefined),
    set: (key, value, ttlSeconds) => {
      store(key, value, ttlSeconds);
      return Promise.resolve();
    },
    wrap,
  };
}
