import { abortedError, throwIfAborted } from './errors.ts';

/** `Promise.all` over `items` with at most `limit` running. Results keep the input order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      throwIfAborted(signal);
      const index = next++;
      try {
        results[index] = await fn(items[index] as T, index);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };
  throwIfAborted(signal);
  const workers = Math.min(Math.max(1, Math.floor(limit)), items.length);
  await Promise.all(Array.from({ length: workers }, worker));
  return results;
}

export interface Queue {
  /** `first` goes ahead of everything that is not, but leaves every second turn to what waits. */
  run<T>(fn: () => Promise<T>, signal?: AbortSignal, first?: boolean): Promise<T>;
}

/**
 * FIFO queue: at most `concurrency` tasks at once, and at least `minIntervalMs` between two starts
 * (the public open-data services allow about one request per second).
 */
export function createQueue(opts: { concurrency: number; minIntervalMs: number }): Queue {
  const concurrency = Math.max(1, opts.concurrency);
  const ahead: (() => void)[] = [];
  const behind: (() => void)[] = [];
  // a steady stream of urgent tasks must not shut out the others
  let othersTurn = false;
  const next = () => (ahead.length > 0 && !(othersTurn && behind.length > 0) ? ahead : behind);
  let active = 0;
  let lastStart = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const pump = () => {
    if (timer !== undefined || active >= concurrency || next().length === 0) return;
    const wait = lastStart + opts.minIntervalMs - Date.now();
    // longer than the interval only when the clock has been set back
    if (wait > 0 && wait <= opts.minIntervalMs) {
      timer = setTimeout(() => {
        timer = undefined;
        pump();
      }, wait);
      return;
    }
    const line = next();
    othersTurn = line === ahead;
    const start = line.shift();
    active++;
    lastStart = Date.now();
    start?.();
    pump();
  };

  return {
    run<T>(fn: () => Promise<T>, signal?: AbortSignal, first = false): Promise<T> {
      const waiting = first ? ahead : behind;
      return new Promise<T>((resolve, reject) => {
        if (signal?.aborted) return reject(abortedError(signal.reason));
        const onAbort = () => {
          const index = waiting.indexOf(start);
          if (index < 0) return;
          waiting.splice(index, 1);
          if (next().length === 0) {
            clearTimeout(timer);
            timer = undefined;
          }
          reject(abortedError(signal?.reason));
        };
        const start = () => {
          signal?.removeEventListener('abort', onAbort);
          void (async () => fn())()
            .then(resolve, reject)
            .finally(() => {
              active--;
              pump();
            });
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        waiting.push(start);
        pump();
      });
    },
  };
}
