import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGenerationStore, type PlanRun } from '../lib/stores/generation.ts';
import { PlanningGuard } from './PlanningGuard.tsx';

/** A run with only the part that matters here. */
const run = <R,>(status: PlanRun<R>['status']) => ({ status }) as PlanRun<R>;

const leaving = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented ? 'asks' : 'leaves';
};

const release = vi.fn(() => Promise.resolve());
const request = vi.fn(() => Promise.resolve({ release }));

beforeEach(() => {
  release.mockClear();
  request.mockClear();
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } });
  render(<PlanningGuard />);
});
afterEach(() => {
  useGenerationStore.setState({ generation: null, refinements: {} });
  Reflect.deleteProperty(navigator, 'wakeLock');
  vi.restoreAllMocks();
});

const plan = (status: PlanRun<never>['status']) =>
  act(async () => useGenerationStore.setState({ generation: run(status) }));

describe('PlanningGuard', () => {
  it('asks before the page is left, but only while a trip is being planned', async () => {
    expect(leaving()).toBe('leaves');
    await plan('running');
    expect(leaving()).toBe('asks');
    await plan('succeeded');
    expect(leaving()).toBe('leaves');
  });

  it('does the same while an existing trip is being changed', async () => {
    await act(async () => useGenerationStore.setState({ refinements: { a: run('running') } }));
    expect(leaving()).toBe('asks');
    await act(async () => useGenerationStore.setState({ refinements: { a: run('failed') } }));
    expect(leaving()).toBe('leaves');
  });

  it('keeps the screen on until the plan is there', async () => {
    await plan('running');
    expect(request).toHaveBeenCalledExactlyOnceWith('screen');
    expect(release).not.toHaveBeenCalled();
    await plan('succeeded');
    expect(release).toHaveBeenCalledOnce();
  });

  it('asks for the screen again after the traveler looked at something else', async () => {
    await plan('running');
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    visibility.mockReturnValue('hidden');
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(request).toHaveBeenCalledOnce();
    visibility.mockReturnValue('visible');
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('gives back a screen lock that is granted too late', async () => {
    let grant: (lock: { release: typeof release }) => void = () => {};
    request.mockReturnValueOnce(new Promise((resolve) => (grant = resolve)));
    await plan('running');
    await plan('cancelled');
    await act(async () => grant({ release }));
    expect(release).toHaveBeenCalledOnce();
  });

  it('plans on when the browser refuses', async () => {
    request.mockRejectedValueOnce(new DOMException('low battery', 'NotAllowedError'));
    await plan('running');
    expect(leaving()).toBe('asks');
  });
});
