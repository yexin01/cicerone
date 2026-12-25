import { describe, expect, it, vi } from 'vitest';
import { abortedError } from './errors.ts';
import { createMemoryCache } from './cache.ts';

function clock() {
  let time = 0;
  return { now: () => time, advance: (ms: number) => void (time += ms) };
}

describe('createMemoryCache', () => {
  it('expires entries after their TTL', async () => {
    const { now, advance } = clock();
    const cache = createMemoryCache({ now });
    await cache.set('a', 1, 10);
    advance(9_999);
    await expect(cache.get('a')).resolves.toBe(1);
    advance(1);
    await expect(cache.get('a')).resolves.toBeUndefined();
  });

  it('evicts the least recently used entry', async () => {
    const cache = createMemoryCache({ maxEntries: 2 });
    await cache.set('a', 1, 60);
    await cache.set('b', 2, 60);
    await cache.get('a');
    await cache.set('c', 3, 60);
    await expect(cache.get('a')).resolves.toBe(1);
    await expect(cache.get('b')).resolves.toBeUndefined();
    await expect(cache.get('c')).resolves.toBe(3);
  });

  it('shares one computation between concurrent callers', async () => {
    const cache = createMemoryCache();
    const compute = vi.fn(() => Promise.resolve('value'));
    await expect(Promise.all([cache.wrap('k', 60, compute), cache.wrap('k', 60, compute)])).resolves.toEqual([
      'value',
      'value',
    ]);
    await expect(cache.wrap('k', 60, compute)).resolves.toBe('value');
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it('does not cache a rejection', async () => {
    const cache = createMemoryCache();
    const compute = vi
      .fn<() => Promise<number>>()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(2);
    const both = await Promise.allSettled([cache.wrap('k', 60, compute), cache.wrap('k', 60, compute)]);
    expect(both.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    await expect(cache.wrap('k', 60, compute)).resolves.toBe(2);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it('recomputes for a waiter when another caller cancelled the shared work', async () => {
    const cache = createMemoryCache();
    const first = cache.wrap('k', 60, () => Promise.reject(abortedError()));
    const second = cache.wrap('k', 60, () => Promise.resolve('mine'));
    await expect(first).rejects.toMatchObject({ code: 'aborted' });
    await expect(second).resolves.toBe('mine');
  });
});
