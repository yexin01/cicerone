import { describe, expect, it, vi } from 'vitest';
import { toast } from '../components/ui/toast.ts';
import { ApiError } from '../lib/api/errors.ts';
import { createQueryClient, reportMutationError, retryDelay, shouldRetry } from './queryClient.ts';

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

  it('says so at once when the wait is longer than the retries', () => {
    expect(shouldRetry(0, { retryable: true, retryAfterSeconds: 480 })).toBe(false);
    // the limit per minute: the second retry gets through
    expect(shouldRetry(0, { retryable: true, retryAfterSeconds: 58 })).toBe(true);
  });

  it('does not refetch on focus or retry mutations', () => {
    const defaults = createQueryClient().getDefaultOptions();
    expect(defaults.queries?.refetchOnWindowFocus).toBe(false);
    expect(defaults.mutations?.retry).toBe(false);
  });
});

describe('failed actions', () => {
  it('are reported once, unless the screen does so itself or the traveler cancelled', () => {
    const shown = vi.spyOn(toast, 'error').mockReturnValue('id');
    reportMutationError(new ApiError('upstream_error', 'The service is busy.'), undefined);
    reportMutationError(new ApiError('upstream_error', 'Handled on screen.'), { handlesErrors: true });
    reportMutationError(new ApiError('aborted', 'Cancelled.'), undefined);
    expect(shown.mock.calls.map(([message]) => message)).toEqual(['The service is busy.']);
  });
});
