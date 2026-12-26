/**
 * Calls to several models about the same request at the same time. The first to speak gets it, so asking
 * one more costs no time that the others have already put in.
 */
import { anySignal } from '../../lib/abort.ts';
import { Failure } from './errors.ts';

/** Settles with `promise`, or rejects as soon as `signal` aborts, whether or not the work listens. */
export function raceAbort<T>(promise: PromiseLike<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Failure('aborted'));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

/** Resolves after `ms`, unless `signal` aborts or `work` settles first. */
function within<T>(ms: number, signal: AbortSignal, work?: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const over = new Promise<undefined>((resolve) => {
    // a timer cannot be endless
    if (Number.isFinite(ms)) timer = setTimeout(resolve, ms, undefined);
  });
  return raceAbort(work ? Promise.race([work, over]) : over, signal).finally(() => clearTimeout(timer));
}

/** One call of one model. */
export interface Call {
  model: string;
  /** Whether it follows a failure of the same model. */
  again: boolean;
  /** When the request goes out, which is after a pause if there is one. */
  askedAt: number;
}

/** The next piece of an answer or its end, or why there is none. */
type Word<T, R> = { from: Call } & ({ next: IteratorResult<T, R> } | { error: unknown });

export type Heard<T, R> =
  | {
      from: Call;
      next: IteratorResult<T, R>;
      /** Other models that were asked before and have been quiet for too long. */
      outwaited: string[];
    }
  | { from: Call; error: unknown };

interface Line<T, R> {
  words: AsyncGenerator<T, R>;
  word: Promise<Word<T, R>>;
  /** Since when something could have been heard: the last word, or the end of a pause before the call. */
  quietSince: number;
  hangUp: () => void;
}

/** How many calls may work on one request at the same time. */
export const MAX_AT_ONCE = 6;

export function createCalls<T, R>(
  dial: (model: string, signal: AbortSignal) => AsyncGenerator<T, R>,
  {
    signal,
    patienceMs,
  }: { signal: AbortSignal; /** How long is too long to say nothing. */ patienceMs: number },
) {
  /** In the order they were asked. */
  const lines = new Map<Call, Line<T, R>>();

  async function* dialAfter(pauseMs: number, model: string, line: AbortSignal): AsyncGenerator<T, R> {
    if (pauseMs > 0) await within(pauseMs, line);
    return yield* dial(model, line);
  }

  const hear = (from: Call, words: AsyncGenerator<T, R>): Promise<Word<T, R>> =>
    words.next().then(
      (next) => ({ from, next }),
      (error: unknown) => ({ from, error }),
    );

  const close = (call: Call) => {
    lines.get(call)?.hangUp();
    lines.delete(call);
  };

  return {
    size: () => lines.size,
    /** Who is being asked. */
    models: () => [...new Set([...lines.keys()].map(({ model }) => model))],

    /**
     * One call too many takes the place of the second: where all take long, the first is the next to
     * speak, and where some never do, it is as likely as not to be one of those.
     */
    ask(model: string, opts: { pauseMs?: number; again?: boolean } = {}): void {
      const { pauseMs = 0, again = false } = opts;
      const [, second] = lines.keys();
      if (second && lines.size >= MAX_AT_ONCE) close(second);

      const call: Call = { model, again, askedAt: Date.now() + pauseMs };
      const line = new AbortController();
      const words = dialAfter(pauseMs, model, anySignal([signal, line.signal]));
      const hangUp = () => {
        line.abort();
        // not awaited: a call that ignores its signal must not hold the others up
        void words.return(undefined as never).then(undefined, () => {});
      };
      lines.set(call, { words, word: hear(call, words), quietSince: call.askedAt, hangUp });
    },

    /** What is heard next, or nothing when all stay quiet for too long. */
    async next(): Promise<Heard<T, R> | undefined> {
      const all = [...lines.values()];
      // nobody speaks before a pause is over, but it is no reason to be patient with the others
      const pauseMs = Math.max(0, Math.min(...all.map((line) => line.quietSince)) - Date.now());
      const word = await within(pauseMs + patienceMs, signal, Promise.race(all.map((line) => line.word)));
      if (!word) return undefined;
      const { from } = word;
      if ('error' in word) {
        close(from);
        return word;
      }

      const now = Date.now();
      const asked = [...lines];
      const outwaited = asked
        .slice(
          0,
          asked.findIndex(([call]) => call === from),
        )
        .filter(([{ model }, line]) => model !== from.model && now - line.quietSince >= patienceMs)
        .map(([{ model }]) => model);
      for (const [call, line] of asked) {
        if (call !== from) close(call);
        else if (word.next.done) lines.delete(call);
        else Object.assign(line, { word: hear(from, line.words), quietSince: now });
      }
      return { ...word, outwaited: [...new Set(outwaited)] };
    },

    hangUp(): void {
      for (const call of [...lines.keys()]) close(call);
    },
  };
}
