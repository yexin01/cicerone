import { describe, expect, it } from 'vitest';
import { createQueryClient, retryDelay, shouldRetry } from './queryClient.ts';

describe('query defaults', () => {
  it('retries at most twice, and never what cannot be helped', () => {
    expect(shouldRetry(0, new Error('x'))).toBe(true);
    expect(shouldRetry(1, new Error('x'))).toBe(true);
    expect(shouldRetry(2, new Error('x'))).toBe(false);
    expect(shouldRetry(0, { retryable: false })).toBe(false);
    expect(shouldRetry(0, { retryable: true })).toBe(true);
    expect(shouldRetry(0, null)).toBe(true);
  });

  it('waits as long as the server asks, within reason', () => {
    expect(retryDelay(0, {})).toBe(1000);
    expect(retryDelay(2, {})).toBe(4000);
    expect(retryDelay(9, {})).toBe(8000);
    expect(retryDelay(0, { retryAfterSeconds: 5 })).toBe(5000);
    expect(retryDelay(0, { retryAfterSeconds: 900 })).toBe(30_000);
  });

  it('does not refetch on focus or retry mutations', () => {
    const defaults = createQueryClient().getDefaultOptions();
    expect(defaults.queries?.refetchOnWindowFocus).toBe(false);
    expect(defaults.mutations?.retry).toBe(false);
  });
});
