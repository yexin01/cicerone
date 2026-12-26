import { getEventListeners } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { anySignal } from './abort.ts';

describe('anySignal', () => {
  it('aborts with the first of them, for its reason, and leaves the others alone', () => {
    const [traveler, budget] = [new AbortController(), new AbortController()];
    const signal = anySignal([traveler.signal, budget.signal]);
    const listener = vi.fn();
    signal.addEventListener('abort', listener);
    expect(signal.aborted).toBe(false);

    budget.abort(new Error('out of time'));
    traveler.abort(new Error('gone'));
    expect(signal.reason).toEqual(new Error('out of time'));
    expect(listener).toHaveBeenCalledOnce();
    expect(traveler.signal.reason).toEqual(new Error('gone'));
    expect(getEventListeners(traveler.signal, 'abort')).toEqual([]);
  });

  it('has ended when one of them had', () => {
    const traveler = new AbortController();
    const signal = anySignal([traveler.signal, AbortSignal.abort('before')]);
    expect(signal.reason).toBe('before');
    expect(getEventListeners(traveler.signal, 'abort')).toEqual([]);
  });

  it('takes a time limit and signals that nobody gave', async () => {
    const only = new AbortController().signal;
    expect(anySignal([undefined, only])).toBe(only);
    expect(anySignal([undefined]).aborted).toBe(false);

    const signal = anySignal([undefined, only, AbortSignal.timeout(5)]);
    await delay(20);
    expect(signal.reason).toMatchObject({ name: 'TimeoutError' });
  });

  it.each([
    ['a listener nobody took off', () => new AbortController().signal, true],
    ['a time limit nobody waited for', () => AbortSignal.timeout(60_000), false],
  ])('is freed once it has ended, with %s', async (_, limit, listens) => {
    setFlagsFromString('--expose-gc');
    const collectGarbage = runInNewContext('gc') as () => void;
    const finished = () => {
      const request = new AbortController();
      const signal = anySignal([request.signal, limit()]);
      if (listens) signal.addEventListener('abort', () => undefined);
      request.abort();
      return new WeakRef(signal);
    };
    const signal = finished();
    await delay(1);
    collectGarbage();
    expect(signal.deref()).toBeUndefined();
  });
});
