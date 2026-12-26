import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCalls } from './calls.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const pause = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

/** Models that say each of their words after a pause in seconds, and `end` with the last one. */
function setup(script: Record<string, (number | Error)[]>) {
  const turn = new AbortController();
  const asked: { model: string; signal: AbortSignal; closed: boolean }[] = [];
  const calls = createCalls(async function* (model, signal): AsyncGenerator<string, string> {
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
  }, turn.signal);

  /** What is heard within `patience` seconds. */
  const hear = async (patience: number) => {
    const heard = calls.next(patience * 1000);
    await vi.advanceTimersByTimeAsync(patience * 1000);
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
    const { calls, hear, asked } = setup({ a: [9, 1], b: [3, 1], c: [5] });
    for (const model of ['a', 'b', 'c']) calls.ask(model);
    // whoever was asked earlier had longer; the one asked later had less
    expect(await hear(4)).toEqual(['b', 'b 3', 'a']);
    expect(calls.size()).toBe(1);
    expect(asked.map(({ signal }) => signal.aborted)).toEqual([true, false, true]);
    expect(await hear(4)).toEqual(['b', 'b 1']);
    expect(await hear(4)).toEqual(['b', 'b end']);
    expect(calls.size()).toBe(0);
  });

  it('names every other model once that had longer than the one that spoke', async () => {
    const { calls, hear } = setup({ a: [9], b: [2] });
    for (const model of ['a', 'a', 'b']) calls.ask(model);
    expect(await hear(4)).toEqual(['b', 'b 2', 'a']);

    // a second request to the same model says nothing against it
    const twice = setup({ a: [3] });
    twice.calls.ask('a');
    await twice.hear(1);
    twice.calls.ask('a');
    expect(await twice.hear(4)).toEqual(['a', 'a 3']);
  });

  it('says when all are quiet, and keeps what comes later', async () => {
    const { calls, hear } = setup({ a: [5] });
    calls.ask('a');
    expect(await hear(4)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await hear(0)).toEqual(['a', 'a 5']);
  });

  it('tells of a failure without giving up on the others', async () => {
    const lost = new Error('lost');
    const { calls, hear, open } = setup({ a: [6], b: [lost] });
    calls.ask('a');
    calls.ask('b');
    expect(await hear(1)).toEqual(['b', lost]);
    expect(open()).toEqual(['a']);
    expect(await hear(6)).toEqual(['a', 'a 6']);
  });

  it('does not take a pause of its own for silence', async () => {
    const { calls, asked } = setup({ a: [2] });
    calls.ask('a', { pauseMs: 30_000, again: true });
    const heard = calls.next(4000);
    await vi.advanceTimersByTimeAsync(29_900);
    expect(asked).toEqual([]);
    await vi.advanceTimersByTimeAsync(2100);
    expect(await heard).toMatchObject({ from: { model: 'a', again: true }, next: { value: 'a 2' } });
  });

  it('closes every line when it is over', async () => {
    const { calls, hear, asked, open } = setup({ a: [9], b: [9] });
    calls.ask('a');
    calls.ask('b');
    await hear(1);
    calls.hangUp();
    expect(asked.every(({ signal }) => signal.aborted)).toBe(true);
    await vi.advanceTimersByTimeAsync(9000);
    expect(open()).toEqual([]);
    expect(calls.size()).toBe(0);
  });

  it('stops listening when the turn is called off', async () => {
    const { calls, turn, asked } = setup({ a: [9] });
    calls.ask('a');
    const heard = calls.next(5000);
    turn.abort();
    await expect(heard).rejects.toMatchObject({ kind: 'aborted' });
    expect(asked[0]!.signal.aborted).toBe(true);
  });
});
