import { afterEach, expect, it, vi } from 'vitest';
import type { ImportBookingResponse } from '../../../shared/api.ts';
import { leaveForSetup, takeForSetup } from './handoff.ts';

const booking: ImportBookingResponse = { kind: 'flight', found: [], logistics: {} };

afterEach(() => {
  vi.useRealTimers();
});

it('hands a booking over once', () => {
  leaveForSetup(booking);
  expect(takeForSetup()).toBe(booking);
  expect(takeForSetup()).toBeUndefined();
});

it('drops one that trip setup did not take at once', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(0);
  leaveForSetup(booking);
  vi.setSystemTime(60_000);
  expect(takeForSetup()).toBeUndefined();
});
