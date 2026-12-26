import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCalls, MAX_AT_ONCE } from './calls.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const seconds = (n: number) => vi.advanceTimersByTimeAsync(n * 1000);
const pause = (n: number) => new Promise((resolve) => setTimeout(resolve, n * 1000));

/** Models that say each of their words after a pause in seconds, and `end` with the last one. */
function setup(script: Record<string, (number | Error)[]>, patience = 4) {
  const turn = new AbortController();
  const asked: { model: string; signal: AbortSignal; closed: boolean }[] = [];
  const calls = createCalls(
    async function* (model, signal): AsyncGenerator<string, string> {
      const line = { model, signal, closed: false };
      asked.push(line);
      try {
        for (const word of script[model]!) {
          if (word instanceof Error) throw word;
          await pause(word);
          yield `${model} ${word}`;
        }
        return `${model} end`;
      } finally {
        line.closed = true;
      }
    },
    { signal: turn.signal, patienceMs: patience * 1000 },
  );

  /** What is heard before the patience runs out: who, what, and whom it says something against. */
  const hear = async () => {
    const heard = calls.next();
    await seconds(patience);
    const word = await heard;
    if (!word) return undefined;
    if ('error' in word) return [word.from.model, word.error];
    return [word.from.model, word.next.value, ...word.outwaited];
  };
  return {
    calls,
    hear,
    asked,
    turn,
    open: () => asked.filter(({ closed }) => !closed).map((line) => line.model),
  };
}

describe('calls side by side', () => {
  it('lets the first to speak go on and hangs up on the others', async () => {
    const { calls, hear, asked } = setup({ a: [9], b: [3, 1], c: [5] });
    for (const model of ['a', 'b', 'c']) calls.ask(model);
    expect(await hear()).toEqual(['b', 'b 3']);
    expect(calls.size()).toBe(1);
    expect(asked.map(({ signal }) => signal.aborted)).toEqual([true, false, true]);
    expect(await hear()).toEqual(['b', 'b 1']);
    expect(await hear()).toEqual(['b', 'b end']);
    expect(calls.size()).toBe(0);
    expect(asked[1]!.signal.aborted).toBe(false);
  });

  it('names every other model once that was asked before and has been quiet for too long', async () => {
    const { calls, hear } = setup({ a: [20], b: [2], c: [20] });
    for (const model of ['a', 'a']) calls.ask(model);
    expect(await hear()).toBeUndefined();
    for (const model of ['b', 'c']) calls.ask(model);
    expect(await hear()).toEqual(['b', 'b 2', 'a']);
  });

  it('holds nothing against a model that was asked only a moment before, or that spoke itself', async () => {
    const recent = setup({ a: [9], b: [2] });
    recent.calls.ask('a');
    await seconds(1);
    recent.calls.ask('b');
    expect(await recent.hear()).toEqual(['b', 'b 2']);

    const same = setup({ a: [6] });
    same.calls.ask('a');
    await same.hear();
    same.calls.ask('a');
    expect(await same.hear()).toEqual(['a', 'a 6']);
  });

  it('counts the quiet of one that stops halfway from its last word', async () => {
    const { calls, hear } = setup({ a: [3, 20], b: [1], c: [3] });
    calls.ask('a');
    expect(await hear()).toEqual(['a', 'a 3']);
    calls.ask('b');
    // it said something four seconds ago, of which one has passed already
    expect(await hear()).toEqual(['b', 'b 1']);

    const later = setup({ a: [3, 20], b: [3] });
    later.calls.ask('a');
    await later.hear();
    later.calls.ask('b');
    expect(await later.hear()).toEqual(['b', 'b 3', 'a']);
  });

  it('says when all are quiet, and keeps what comes later', async () => {
    const { calls, hear } = setup({ a: [5] });
    calls.ask('a');
    expect(await hear()).toBeUndefined();
    await seconds(20);
    expect(await hear()).toEqual(['a', 'a 5']);
  });

  it('tells of a failure without giving up on the others', async () => {
    const lost = new Error('lost');
    const { calls, hear, open, asked } = setup({ a: [6], b: [lost] });
    calls.ask('a');
    calls.ask('b');
    expect(await hear()).toEqual(['b', lost]);
    expect(open()).toEqual(['a']);
    // whatever is left of the one that failed is of no use
    expect(asked.map(({ signal }) => signal.aborted)).toEqual([false, true]);
    expect(await hear()).toEqual(['a', 'a 6']);
  });

  it('does not take a pause of its own for silence', async () => {
    const { calls, asked } = setup({ a: [2] });
    calls.ask('a', { pauseMs: 30_000, again: true });
    const heard = calls.next();
    await seconds(29.9);
    expect(asked).toEqual([]);
    await seconds(2.1);
    expect(await heard).toMatchObject({ from: { model: 'a', again: true }, next: { value: 'a 2' } });
  });

  it('is no more patient with the others while one takes a pause', async () => {
    const { calls, hear } = setup({ a: [50], b: [1] });
    calls.ask('a');
    calls.ask('b', { pauseMs: 30_000, again: true });
    expect(await hear()).toBeUndefined();
  });

  it('gives the place of the second to one too many', async () => {
    const { calls, hear, open } = setup({ a: [9], b: [9], c: [9], d: [1] });
    for (const model of ['a', 'b', ...Array.from({ length: MAX_AT_ONCE - 2 }, () => 'c')]) calls.ask(model);
    await seconds(0);
    expect(open()).toHaveLength(MAX_AT_ONCE);
    calls.ask('d');
    expect(calls.size()).toBe(MAX_AT_ONCE);
    expect(calls.models()).toEqual(['a', 'c', 'd']);
    expect(await hear()).toEqual(['d', 'd 1']);
  });

  it('closes every line when it is over', async () => {
    const { calls, hear, asked, open } = setup({ a: [9], b: [9] });
    calls.ask('a');
    calls.ask('b');
    await hear();
    calls.hangUp();
    expect(asked.every(({ signal }) => signal.aborted)).toBe(true);
    await seconds(9);
    expect(open()).toEqual([]);
    expect(calls.size()).toBe(0);
  });

  it('stops listening when the turn is called off', async () => {
    const { calls, turn, asked } = setup({ a: [9] });
    calls.ask('a');
    const heard = calls.next();
    turn.abort();
    await expect(heard).rejects.toMatchObject({ kind: 'aborted' });
    expect(asked[0]!.signal.aborted).toBe(true);
  });
});
