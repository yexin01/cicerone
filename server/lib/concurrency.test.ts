import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueue, mapLimit } from './concurrency.ts';

afterEach(() => {
  vi.useRealTimers();
});

const later = <T>(value: T, ms: number) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

describe('mapLimit', () => {
  it('keeps the input order and respects the limit', async () => {
    let active = 0;
    let most = 0;
    const result = await mapLimit([5, 1, 3, 2], 2, async (ms) => {
      most = Math.max(most, ++active);
      await later(null, ms);
      active--;
      return ms * 10;
    });
    expect(result).toEqual([50, 10, 30, 20]);
    expect(most).toBe(2);
  });

  it('stops scheduling when aborted', async () => {
    const controller = new AbortController();
    const fn = vi.fn((n: number) => {
      if (n === 2) controller.abort();
      return Promise.resolve(n);
    });
    await expect(mapLimit([1, 2, 3, 4], 1, fn, controller.signal)).rejects.toMatchObject({ code: 'aborted' });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('stops scheduling after a failure', async () => {
    const fn = vi.fn(() => Promise.reject(new Error('no')));
    await expect(mapLimit([1, 2, 3], 1, fn)).rejects.toThrow('no');
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('createQueue', () => {
  it('spaces the starts of tasks', async () => {
    vi.useFakeTimers({ now: 0 });
    const queue = createQueue({ concurrency: 1, minIntervalMs: 1000 });
    const starts: number[] = [];
    const task = () => {
      starts.push(Date.now());
      return Promise.resolve(starts.length);
    };
    const results = Promise.all([queue.run(task), queue.run(task), queue.run(task)]);
    await vi.advanceTimersByTimeAsync(2000);
    await expect(results).resolves.toEqual([1, 2, 3]);
    expect(starts).toEqual([0, 1000, 2000]);
  });

  it('does not stop when the clock is set back', async () => {
    vi.useFakeTimers({ now: 3_600_000 });
    const queue = createQueue({ concurrency: 1, minIntervalMs: 1000 });
    await queue.run(() => Promise.resolve());
    vi.setSystemTime(0);
    await expect(queue.run(() => Promise.resolve('ran'))).resolves.toBe('ran');
  });

  it('gives what is urgent every second turn until it is done', async () => {
    vi.useFakeTimers({ now: 0 });
    const queue = createQueue({ concurrency: 1, minIntervalMs: 1000 });
    const order: string[] = [];
    const add = (name: string, first?: boolean, signal?: AbortSignal) =>
      queue.run(() => Promise.resolve(order.push(name)), signal, first).catch(() => null);
    const left = new AbortController();
    const all = [add('a'), add('b'), add('c'), add('d'), add('left', true, left.signal), add('now', true)];
    left.abort();
    await vi.advanceTimersByTimeAsync(500);
    all.push(add('and now', true), add('at last', true));
    await vi.advanceTimersByTimeAsync(7000);
    await Promise.all(all);
    expect(order).toEqual(['a', 'now', 'b', 'and now', 'c', 'at last', 'd']);
  });

  it('keeps nobody waiting for a turn that no one else wants', async () => {
    vi.useFakeTimers({ now: 0 });
    const queue = createQueue({ concurrency: 1, minIntervalMs: 1000 });
    const starts: number[] = [];
    const task = () => Promise.resolve(starts.push(Date.now()));
    const all = [
      queue.run(task, undefined, true),
      queue.run(task, undefined, true),
      queue.run(task, undefined, true),
    ];
    await vi.advanceTimersByTimeAsync(2000);
    all.push(queue.run(task));
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all(all);
    expect(starts).toEqual([0, 1000, 2000, 3000]);
  });

  it('limits concurrency, survives failures and drops cancelled tasks', async () => {
    const queue = createQueue({ concurrency: 1, minIntervalMs: 0 });
    const controller = new AbortController();
    const skipped = vi.fn(() => Promise.resolve());
    const failing = queue.run(() => later(null, 5).then(() => Promise.reject(new Error('boom'))));
    const cancelled = queue.run(skipped, controller.signal);
    const next = queue.run(() => Promise.resolve('ran'));
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ code: 'aborted' });
    await expect(failing).rejects.toThrow('boom');
    await expect(next).resolves.toBe('ran');
    expect(skipped).not.toHaveBeenCalled();
  });
});
