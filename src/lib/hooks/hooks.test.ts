import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUiStore } from '../stores/ui.ts';
import { sampleItinerary } from '../../test/msw/fixtures.ts';
import { resetDataLayer } from '../../test/msw/state.ts';
import { useAbortController } from './useAbortController.ts';
import { useDebouncedValue } from './useDebouncedValue.ts';
import { useGeolocation } from './useGeolocation.ts';
import { useMoment } from './useMoment.ts';
import { useNow } from './useNow.ts';
import { useOnlineStatus } from './useOnlineStatus.ts';

beforeEach(resetDataLayer);

describe('useDebouncedValue', () => {
  it('follows once the value stops changing', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ v }) => useDebouncedValue(v, 100), {
      initialProps: { v: 'a' },
    });
    rerender({ v: 'b' });
    act(() => void vi.advanceTimersByTime(60));
    rerender({ v: 'c' });
    act(() => void vi.advanceTimersByTime(60));
    expect(result.current).toBe('a');
    act(() => void vi.advanceTimersByTime(60));
    expect(result.current).toBe('c');
    vi.useRealTimers();
  });
});

describe('useAbortController', () => {
  it('aborts the previous request and the last one on unmount', () => {
    const { result, unmount } = renderHook(() => useAbortController(), { wrapper: StrictMode });
    const first = result.current.next();
    const second = result.current.next();
    expect([first.aborted, second.aborted]).toEqual([true, false]);
    unmount();
    expect(second.aborted).toBe(true);
  });
});

describe('useNow and useOnlineStatus', () => {
  it('ticks and stops', () => {
    vi.useFakeTimers({ now: 0 });
    const { result, unmount } = renderHook(() => useNow(1000));
    act(() => void vi.advanceTimersByTime(1000));
    expect(result.current.getTime()).toBe(1000);
    vi.setSystemTime(50_000);
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(result.current.getTime()).toBe(50_000);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it('follows the browser', () => {
    const { result } = renderHook(() => useOnlineStatus());
    expect(result.current).toBe(true);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => void window.dispatchEvent(new Event('offline')));
    expect(result.current).toBe(false);
    online.mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event('online')));
    expect(result.current).toBe(true);
  });
});

describe('useGeolocation', () => {
  const position = { coords: { latitude: 1, longitude: 2, accuracy: 5 }, timestamp: 0 };
  const fake = () => {
    let found: PositionCallback = () => {};
    let failed: PositionErrorCallback = () => {};
    const geolocation = {
      getCurrentPosition: vi.fn((ok: PositionCallback, no: PositionErrorCallback) => {
        found = ok;
        failed = no;
      }),
      watchPosition: vi.fn((ok: PositionCallback) => {
        found = ok;
        return 7;
      }),
      clearWatch: vi.fn(),
    };
    vi.stubGlobal('navigator', { geolocation, onLine: true });
    return {
      geolocation,
      find: () => act(() => found(position as unknown as GeolocationPosition)),
      fail: (code: number) =>
        act(() => failed({ code, PERMISSION_DENIED: 1 } as unknown as GeolocationPositionError)),
    };
  };
  const location = () => useUiStore.getState().userLocation;

  it('does nothing until asked, then stores the position in memory', () => {
    const { geolocation, find } = fake();
    const { result } = renderHook(() => useGeolocation());
    expect(geolocation.getCurrentPosition).not.toHaveBeenCalled();
    act(() => result.current.request());
    expect(result.current.status).toBe('requesting');
    find();
    expect(result.current).toMatchObject({ status: 'granted', message: null });
    expect(location()).toMatchObject({ location: { lat: 1, lng: 2 }, accuracyMeters: 5 });
    expect(localStorage.length).toBe(0);
    act(() => result.current.stop());
    expect(location()).toBeNull();
  });

  it('explains a refusal', () => {
    const { fail } = fake();
    const { result } = renderHook(() => useGeolocation());
    act(() => result.current.request());
    fail(1);
    expect(result.current.status).toBe('denied');
    expect(result.current.message).toContain('turned off');
    act(() => result.current.request());
    fail(3);
    expect(result.current.status).toBe('error');
  });

  it('says when the browser cannot', () => {
    vi.stubGlobal('navigator', { onLine: true });
    const { result } = renderHook(() => useGeolocation());
    act(() => result.current.request());
    expect(result.current.status).toBe('unavailable');
  });

  it('stops watching on unmount and ignores late answers', () => {
    const { geolocation, find } = fake();
    const { result, unmount } = renderHook(() => useGeolocation({ watch: true }), {
      wrapper: StrictMode,
    });
    act(() => result.current.request());
    unmount();
    expect(geolocation.clearWatch).toHaveBeenCalledWith(7);
    find();
    expect(location()).toBeNull();
  });
});

describe('useMoment', () => {
  afterEach(() => void vi.useRealTimers());
  const at = (utc: string) => {
    vi.useFakeTimers({ now: new Date(utc) });
    return renderHook(() => useMoment(sampleItinerary())).result;
  };

  it('runs in steps of five minutes on a day of the trip, by the clock over there', () => {
    const result = at('2026-05-04T12:04:30Z');
    expect(result.current).toEqual({ date: '2026-05-04', time: '14:00' });
    act(() => void vi.advanceTimersByTime(60_000));
    const next = result.current;
    expect(next).toEqual({ date: '2026-05-04', time: '14:05' });
    act(() => void vi.advanceTimersByTime(3 * 60_000));
    expect(result.current).toBe(next);
  });

  it('stands still before the trip, where only the date counts', () => {
    const result = at('2026-05-01T12:00:00Z');
    const first = result.current;
    act(() => void vi.advanceTimersByTime(60 * 60_000));
    expect(result.current).toBe(first);
    expect(first).toEqual({ date: '2026-05-01', time: '00:00' });
  });
});
