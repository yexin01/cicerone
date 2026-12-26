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
}

/** The next piece of an answer or its end, or why there is none. */
type Word<T, R> = { from: Call } & ({ next: IteratorResult<T, R> } | { error: unknown });

export type Heard<T, R> =
  | { from: Call; next: IteratorResult<T, R>; /** Other models that had longer. */ outwaited: string[] }
  | { from: Call; error: unknown };

interface Line<T, R> {
  words: AsyncGenerator<T, R>;
  word: Promise<Word<T, R>>;
  hangUp: () => void;
}

export function createCalls<T, R>(
  dial: (model: string, signal: AbortSignal) => AsyncGenerator<T, R>,
  signal: AbortSignal,
) {
  /** In the order they were asked. */
  const lines = new Map<Call, Line<T, R>>();
  /** The end of a pause before a model is asked again. Until then nobody is expected to speak. */
  let resumesAt = 0;

  async function* dialAfter(pauseMs: number, model: string, line: AbortSignal): AsyncGenerator<T, R> {
    if (pauseMs > 0) await within(pauseMs, line);
    return yield* dial(model, line);
  }

  const hear = (from: Call, words: AsyncGenerator<T, R>): Promise<Word<T, R>> =>
    words.next().then(
      (next) => ({ from, next }),
      (error: unknown) => ({ from, error }),
    );

  return {
    size: () => lines.size,
    /** Who is being asked. */
    models: () => [...new Set([...lines.keys()].map(({ model }) => model))],

    ask(model: string, opts: { pauseMs?: number; again?: boolean } = {}): void {
      const { pauseMs = 0, again = false } = opts;
      const call: Call = { model, again };
      const line = new AbortController();
      const words = dialAfter(pauseMs, model, anySignal([signal, line.signal]));
      const hangUp = () => {
        line.abort();
        // not awaited: a call that ignores its signal must not hold the others up
        void words.return(undefined as never).then(undefined, () => {});
      };
      resumesAt = Date.now() + pauseMs;
      lines.set(call, { words, word: hear(call, words), hangUp });
    },

    /** What is heard next, or nothing when all stay quiet for `patienceMs`. */
    async next(patienceMs: number): Promise<Heard<T, R> | undefined> {
      const quietMs = patienceMs + Math.max(0, resumesAt - Date.now());
      const words = [...lines.values()].map((line) => line.word);
      const word = await within(quietMs, signal, Promise.race(words));
      if (!word) return undefined;
      const { from } = word;
      if ('error' in word) {
        lines.delete(from);
        return word;
      }

      const asked = [...lines.keys()];
      for (const [call, line] of lines) {
        if (call !== from) line.hangUp();
        if (call !== from || word.next.done) lines.delete(call);
        else line.word = hear(from, line.words);
      }
      const earlier = asked.slice(0, asked.indexOf(from)).map(({ model }) => model);
      return { ...word, outwaited: [...new Set(earlier)].filter((model) => model !== from.model) };
    },

    hangUp(): void {
      for (const line of lines.values()) line.hangUp();
      lines.clear();
    },
  };
}
