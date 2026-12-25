import { act, renderHook, waitFor } from '@testing-library/react';
import { delay } from 'msw';
import { http, HttpResponse } from 'msw/http';
import { StrictMode } from 'react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import {
  createQueryWrapper,
  resetDataLayer,
  sampleItinerary,
  url,
  setupMswServer,
} from '../../test/msw/server.ts';
import { useProfileStore } from '../stores/profile.ts';
import { useTripsStore } from '../stores/trips.ts';
import {
  useAlternatives,
  useAutocomplete,
  useBrief,
  useFx,
  useImportText,
  useInspire,
  usePlaceDetails,
  usePlaceSearch,
  useProfileLearn,
  useWeather,
} from './queries.ts';

const server = setupMswServer();

beforeEach(resetDataLayer);

const wrapper = () => ({ wrapper: createQueryWrapper() });

/** Records the URL of every request to a path. */
function spyOn(path: string, respond: () => Response) {
  const seen: URL[] = [];
  server.use(
    http.all(url(path), ({ request }) => {
      seen.push(new URL(request.url));
      return respond();
    }),
  );
  return seen;
}

describe('useAutocomplete', () => {
  const serve = () => {
    const seen: URL[] = [];
    server.use(
      http.get(url(API_PATHS.placesAutocomplete), ({ request }) => {
        const at = new URL(request.url);
        seen.push(at);
        return HttpResponse.json({
          suggestions: [{ provider: 'osm', placeId: 'p', primaryText: at.searchParams.get('q') }],
          provider: 'osm',
        });
      }),
    );
    return seen;
  };

  it('waits for typing to pause and a minimum length, keeping one session token', async () => {
    vi.useFakeTimers();
    const seen = serve();
    const { result, rerender } = renderHook(({ text }) => useAutocomplete(text), {
      initialProps: { text: '' },
      ...wrapper(),
    });
    for (const text of ['d', 'du', 'duo', 'duom']) {
      rerender({ text });
      await act(() => vi.advanceTimersByTimeAsync(100));
    }
    expect(seen).toHaveLength(0);
    await act(() => vi.advanceTimersByTimeAsync(300));
    await vi.waitFor(() => expect(result.current.suggestions[0]?.primaryText).toBe('duom'));
    expect(seen.map((u) => u.searchParams.get('q'))).toEqual(['duom']);
    const token = result.current.sessionToken;
    expect(seen[0]?.searchParams.get('session')).toBe(token);

    rerender({ text: 'duomo' });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(seen.at(-1)?.searchParams.get('session')).toBe(token);

    act(() => result.current.endSession());
    expect(result.current.sessionToken).not.toBe(token);
    const second = result.current.sessionToken;
    rerender({ text: '' });
    expect(result.current.sessionToken).not.toBe(second);
    expect(result.current.suggestions).toEqual([]);
    vi.useRealTimers();
  });

  it('aborts the request for text that is no longer there', async () => {
    const aborted: string[] = [];
    server.use(
      http.get(url(API_PATHS.placesAutocomplete), async ({ request }) => {
        const q = new URL(request.url).searchParams.get('q')!;
        request.signal.addEventListener('abort', () => aborted.push(q));
        if (q === 'slow') await delay('infinite');
        return HttpResponse.json({ suggestions: [], provider: 'osm' });
      }),
    );
    const { rerender, result } = renderHook(({ text }) => useAutocomplete(text, { debounceMs: 0 }), {
      initialProps: { text: 'slow' },
      ...wrapper(),
    });
    await waitFor(() => expect(result.current.isFetching).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    rerender({ text: 'fast' });
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    await waitFor(() => expect(aborted).toEqual(['slow']));
    expect(result.current.error).toBeNull();
  });
});

describe('query hooks', () => {
  it('ask nothing until they have something to ask about', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    renderHook(() => {
      useWeather(null);
      usePlaceDetails(null);
      usePlaceSearch({ q: 'a' });
      usePlaceSearch(null);
      useBrief(null);
      useInspire(null);
      useFx('$', 'EUR');
      useAlternatives(null);
      useAlternatives({ tripId: 'missing', activityId: 'x' });
    }, wrapper());
    expect(fetch).not.toHaveBeenCalled();
  });

  it('return the data of their route', async () => {
    const { result } = renderHook(
      () => ({
        weather: useWeather({ lat: 1, lng: 2, start: '2026-05-04', end: '2026-05-05' }),
        details: usePlaceDetails({ provider: 'osm', id: 'osm:node/7' }, { forDate: '2026-05-04' }),
        search: usePlaceSearch({ q: 'gelato' }),
        brief: useBrief({ destination: 'Florence' }),
        fx: useFx('EUR', 'USD'),
        inspire: useInspire({ vibe: 'warm' }),
      }),
      wrapper(),
    );
    await waitFor(() => expect(Object.values(result.current).every((q) => q.isSuccess)).toBe(true));
    expect(result.current.weather.data?.days).toHaveLength(2);
    expect(result.current.details.data?.id).toBe('osm:node/7');
    expect(result.current.search.data?.places).toHaveLength(1);
    expect(result.current.fx.data?.rate).toBe(1.1);
  });

  it('knows that a currency is worth one of itself', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const { result } = renderHook(() => useFx('EUR', 'EUR'), wrapper());
    expect(result.current.data?.rate).toBe(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports errors as ApiError', async () => {
    server.use(http.get(url(API_PATHS.fx), () => new HttpResponse(null, { status: 503 })));
    const { result } = renderHook(() => useFx('EUR', 'USD'), wrapper());
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toMatchObject({ code: 'provider_unavailable' });
  });

  it('does not regenerate the brief when only the profile or stops change', async () => {
    const seen = spyOn(API_PATHS.destinationBrief, () =>
      HttpResponse.json({ brief: { destination: 'Florence', summary: 's', sources: [] } }),
    );
    const { result, rerender } = renderHook(
      ({ hints }) => useBrief({ destination: 'Florence', activityHints: hints }),
      { initialProps: { hints: ['a'] }, ...wrapper() },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    rerender({ hints: ['a', 'b'] });
    expect(result.current.isFetching).toBe(false);
    expect(seen).toHaveLength(1);
  });

  it('asks for alternatives to a stop, without route geometry', async () => {
    const id = useTripsStore.getState().createTrip(sampleItinerary());
    useTripsStore.getState().applyBackground(id, (it) => {
      const copy = structuredClone(it);
      copy.days[0]!.activities[0]!.leg = {
        options: [
          { id: 'walk', mode: 'walk', label: 'Walk', durationMinutes: 5, source: 'osrm', polyline: 'xyz' },
        ],
      };
      return copy;
    });
    let body = '';
    server.use(
      http.post(url(API_PATHS.tripsAlternatives), async ({ request }) => {
        body = await request.text();
        return HttpResponse.json({ alternatives: [] });
      }),
    );
    const { result } = renderHook(
      () => useAlternatives({ tripId: id, activityId: 'uffizi', hint: 'indoor' }),
      wrapper(),
    );
    await waitFor(() => expect(result.current.data).toEqual([]));
    expect(body).toContain('"hint":"indoor"');
    expect(body).toContain('"profile"');
    expect(body).not.toContain('xyz');
  });
});

describe('mutations', () => {
  it('imports and reports the result', async () => {
    const { result } = renderHook(() => useImportText(), wrapper());
    await act(() => result.current.mutateAsync({ text: 'x' }));
    await waitFor(() => expect(result.current.data?.item.places).toHaveLength(1));
  });

  it('can be cancelled without reporting a failure, also under StrictMode', async () => {
    let aborted = false;
    server.use(
      http.post(url(API_PATHS.importText), async ({ request }) => {
        request.signal.addEventListener('abort', () => (aborted = true));
        await delay('infinite');
        return HttpResponse.json({});
      }),
    );
    const Wrapper = createQueryWrapper();
    const { result } = renderHook(() => useImportText(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <StrictMode>
          <Wrapper>{children}</Wrapper>
        </StrictMode>
      ),
    });
    act(() => result.current.mutate({ text: 'x' }));
    await waitFor(() => expect(result.current.isPending).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    act(() => result.current.cancel());
    await waitFor(() => expect(aborted).toBe(true));
    expect(result.current.isError).toBe(false);
    expect(result.current.isPending).toBe(false);
  });

  it('sends queued signals and stores the suggestions', async () => {
    useProfileStore.getState().recordSignal({ kind: 'like' });
    const { result } = renderHook(() => useProfileLearn(), wrapper());
    await act(() => result.current.mutateAsync());
    expect(useProfileStore.getState().suggestions).toHaveLength(1);
    expect(useProfileStore.getState().pendingSignals).toEqual([]);
  });
});
