import { act, renderHook, waitFor } from '@testing-library/react';
import { delay } from 'msw';
import { http, HttpResponse } from 'msw/http';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act as stop, trip } from '../../../shared/__fixtures__/builders.ts';
import { API_PATHS, LegsRequestSchema } from '../../../shared/api.ts';
import type { LegsRequest } from '../../../shared/api.ts';
import type { Activity, Itinerary } from '../../../shared/schemas.ts';
import {
  legsResponse,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  transportOptions,
  url,
} from '../../test/msw/server.ts';
import { useTripsStore } from '../stores/trips.ts';
import { cancelLegSync, scheduleLegSync, syncLegs, useLegSync, useLegSyncStore } from './legSync.ts';

const server = setupMswServer();

beforeEach(resetDataLayer);

const trips = () => useTripsStore.getState();
const create = (itinerary: Itinerary = sampleItinerary()) => trips().createTrip(itinerary);
const stopOf = (tripId: string, activityId: string): Activity =>
  trips()
    .trips[tripId]!.days.flatMap((d) => d.activities)
    .find((a) => a.id === activityId)!;
const chosen = (tripId: string, activityId: string) => {
  const leg = stopOf(tripId, activityId).leg;
  return leg?.options.find((o) => o.id === leg.selectedOptionId)?.mode;
};
const status = (tripId: string) => useLegSyncStore.getState().byTrip[tripId];

/** Records legs requests; `respond` may hold them back or change the answer. */
function watch(respond?: (body: LegsRequest, n: number) => Promise<Response | undefined>) {
  const seen: LegsRequest[] = [];
  const aborted: number[] = [];
  server.use(
    http.post(url(API_PATHS.routesLegs), async ({ request }) => {
      const body = LegsRequestSchema.parse(await request.json());
      const n = seen.push(body) - 1;
      request.signal.addEventListener('abort', () => aborted.push(n));
      return (await respond?.(body, n)) ?? HttpResponse.json(legsResponse(body));
    }),
  );
  return { seen, aborted };
}

describe('syncLegs', () => {
  it('asks once per day with what a router needs', async () => {
    const { seen } = watch();
    const id = create();
    await syncLegs(id);

    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({
      date: '2026-05-04',
      timeZone: 'Europe/Rome',
      currency: 'EUR',
      travelers: 2,
      modes: ['walk', 'transit', 'drive'],
    });
    expect(seen[0]!.legs.map((l) => [l.id, l.departureTime])).toEqual([
      ['duomo', '10:00'],
      ['lunch', '13:30'],
    ]);
    expect(seen[1]!.legs.map((l) => l.id)).toEqual(['boboli']);
    expect(stopOf(id, 'duomo').leg?.options).toHaveLength(3);
    expect(chosen(id, 'duomo')).toBe('walk');
    expect(stopOf(id, 'uffizi').leg).toBeUndefined();
    expect(status(id)).toMatchObject({
      status: 'idle',
      provider: 'osrm',
      attribution: 'Routes © OpenStreetMap contributors',
    });
    expect(trips().canUndo(id)).toBe(false);
  });

  it('asks for nothing that is already there, and can recompute on demand', async () => {
    const { seen } = watch();
    const id = create();
    await syncLegs(id);
    await syncLegs(id);
    expect(seen).toHaveLength(2);
    await syncLegs(id, { force: true, dayNumbers: [2] });
    expect(seen).toHaveLength(3);
  });

  it('asks about the journeys of the small hours on the next date', async () => {
    const { seen } = watch();
    const at = (lat: number) => ({ coordinates: { lat, lng: 11 }, durationMinutes: 45 });
    const evening = [
      stop('dinner', '20:00', at(43.77)),
      stop('show', '23:30', at(43.78)),
      stop('bar', '00:30', at(43.79)),
      stop('gelato', '01:30', at(43.8)),
    ];
    await syncLegs(create(trip([evening])));
    expect(seen.map((r) => [r.date, r.legs.map((l) => [l.id, l.departureTime])])).toEqual([
      ['2026-05-04', [['dinner', '20:45']]],
      [
        '2026-05-05',
        [
          ['show', '00:15'],
          ['bar', '01:15'],
        ],
      ],
    ]);
  });

  it('splits a long day into batches the API accepts', async () => {
    const { seen } = watch();
    const many = Array.from({ length: 45 }, (_, i) =>
      stop(`s${i}`, '09:00', { coordinates: { lat: 43 + i / 1000, lng: 11 }, durationMinutes: 5 }),
    );
    await syncLegs(create(trip([many])));
    expect(seen.map((r) => r.legs.length)).toEqual([40, 4]);
  });

  it('keeps the traveler’s choice of travel mode when legs are computed again', async () => {
    const id = create();
    await syncLegs(id);
    trips().applyOps(
      id,
      [{ op: 'update_activity', activityId: 'duomo', patch: { selectedTransportOptionId: 'drive' } }],
      { source: 'user' },
    );
    expect(chosen(id, 'duomo')).toBe('drive');
    await syncLegs(id, { force: true });
    expect(chosen(id, 'duomo')).toBe('drive');

    // Also when the leg was dropped by a reorder and the same two stops meet again.
    trips().applyOps(id, [{ op: 'reorder_day', dayNumber: 1, activityIds: ['uffizi', 'duomo', 'lunch'] }], {
      source: 'user',
    });
    await syncLegs(id);
    expect(chosen(id, 'duomo')).toBe('drive');
  });

  it('pushes later stops to make room for the journey but never pulls them earlier on open', async () => {
    const at = (lat: number) => ({ coordinates: { lat, lng: 11 } });
    const id = create(
      trip([
        [
          stop('a', '09:00', at(43.1)),
          stop('b', '10:00', at(43.2)),
          stop('late', '16:00', at(43.3)),
          stop('dinner', '20:00', { ...at(43.4), type: 'food' }),
        ],
      ]),
    );
    await syncLegs(id);
    expect(stopOf(id, 'a').time).toBe('09:00');
    expect(stopOf(id, 'b').time > '10:00').toBe(true);
    expect(stopOf(id, 'late').time).toBe('16:00');
    expect(stopOf(id, 'dinner').time).toBe('20:00');
  });

  it('only fills in the journeys while a page keeps the times', async () => {
    let durationMinutes = 20;
    watch(async (body) =>
      HttpResponse.json({
        provider: 'osrm',
        legs: body.legs.map(({ id }) => ({ id, options: [{ ...transportOptions()[0]!, durationMinutes }] })),
      }),
    );
    const at = (lat: number) => ({ coordinates: { lat, lng: 11 } });
    const id = create(trip([[stop('a', '09:00', at(43.1)), stop('b', '10:00', at(43.2))]]));
    const page = renderHook(() => useLegSync(id, { keepTimes: true }), { wrapper: StrictMode });
    await waitFor(() => expect(chosen(id, 'a')).toBe('walk'), { timeout: 3000 });
    expect(stopOf(id, 'b').time).toBe('10:00');

    // Anywhere else the day makes room for the journey.
    await act(async () => page.unmount());
    durationMinutes = 40;
    await syncLegs(id, { force: true });
    expect(stopOf(id, 'b').time).toBe('10:40');
  });

  it('no longer calls a stop closed at a time that the journey has moved it away from', async () => {
    const at = (lat: number) => ({ coordinates: { lat, lng: 11 } });
    const warnings = [{ code: 'closed' as const, severity: 'error' as const, message: 'Closed at 10:00' }];
    const id = create(
      trip([
        [
          stop('a', '09:00', { ...at(43.1), warnings: [{ ...warnings[0]!, message: 'Closed at 09:00' }] }),
          stop('b', '10:00', { ...at(43.2), warnings }),
        ],
      ]),
    );
    trips().applyOps(id, [{ op: 'update_trip', patch: { title: 'Renamed' } }], { source: 'user' });
    await syncLegs(id);
    const closed = (activityId: string) =>
      stopOf(id, activityId).warnings?.filter((w) => w.code === 'closed');
    expect(stopOf(id, 'b').time).not.toBe('10:00');
    expect(closed('b') ?? []).toEqual([]);
    expect(closed('a')).toHaveLength(1);
    // the version an undo goes back to received the same journey
    trips().undo(id);
    expect(stopOf(id, 'b').time).not.toBe('10:00');
    expect(closed('b') ?? []).toEqual([]);
  });

  it('after an edit, holds meals and times the traveler asked for', async () => {
    const id = create();
    await syncLegs(id);
    trips().applyOps(id, [{ op: 'update_activity', activityId: 'uffizi', patch: { time: '16:00' } }], {
      source: 'user',
    });
    trips().applyOps(id, [{ op: 'reorder_day', dayNumber: 1, activityIds: ['uffizi', 'lunch', 'duomo'] }], {
      source: 'user',
    });
    const lunch = stopOf(id, 'lunch').time;
    await syncLegs(id);
    expect(stopOf(id, 'lunch').time >= lunch).toBe(true);
    expect(stopOf(id, 'lunch').type).toBe('food');
    expect(trips().editedDays[id]).toBeUndefined();
  });

  it('keeps the results when an older edit is undone', async () => {
    const id = create();
    trips().applyOps(id, [{ op: 'update_activity', activityId: 'duomo', patch: { title: 'Cathedral' } }], {
      source: 'user',
    });
    await syncLegs(id);
    trips().undo(id);
    expect(stopOf(id, 'duomo').title).toBe('Duomo');
    expect(stopOf(id, 'duomo').leg).toBeDefined();
    trips().redo(id);
    expect(stopOf(id, 'duomo').leg).toBeDefined();
  });

  it('drops the answer for stops that changed while it was on its way', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { seen } = watch(async (_body, n) => {
      if (n === 0) await gate;
      return undefined;
    });
    const id = create();
    const done = syncLegs(id);
    await waitFor(() => expect(seen).toHaveLength(1));
    trips().applyOps(id, [{ op: 'remove_activity', activityId: 'lunch' }], { source: 'user' });
    release();
    await done;
    // duomo -> lunch is moot; duomo -> uffizi was never asked about.
    expect(stopOf(id, 'duomo').leg).toBeUndefined();
    expect(stopOf(id, 'boboli').leg).toBeDefined();
  });

  it('aborts the running request when an edit needs different journeys', async () => {
    const { seen, aborted } = watch(async (_body, n) => {
      if (n === 0) await delay('infinite');
      return undefined;
    });
    const id = create();
    const first = syncLegs(id);
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(syncLegs(id)).toBe(first);

    trips().applyOps(id, [{ op: 'remove_activity', activityId: 'lunch' }], { source: 'user' });
    await syncLegs(id);
    await waitFor(() => expect(aborted).toContain(0));
    expect(stopOf(id, 'duomo').leg).toBeDefined();
    expect(status(id)?.status).toBe('idle');
  });

  it('does not ask again about a journey without an answer', async () => {
    const { seen } = watch(async (body) =>
      HttpResponse.json({ legs: body.legs.map((l) => ({ id: l.id, options: [] })), provider: 'osrm' }),
    );
    const id = create();
    await syncLegs(id);
    await syncLegs(id);
    expect(seen).toHaveLength(2);
    expect(stopOf(id, 'duomo').leg).toBeUndefined();
  });

  it('reports a failure, leaves the trip usable and keeps what did arrive', async () => {
    watch(async (_body, n) => (n === 1 ? new HttpResponse(null, { status: 503 }) : undefined));
    const id = create();
    await expect(syncLegs(id)).resolves.toBeUndefined();
    expect(status(id)?.status).toBe('error');
    expect(status(id)?.error?.code).toBe('provider_unavailable');
    expect(stopOf(id, 'duomo').leg).toBeDefined();
    expect(stopOf(id, 'boboli').leg).toBeUndefined();
    expect(
      trips().applyOps(id, [{ op: 'remove_activity', activityId: 'gelato' }], { source: 'user' }),
    ).toMatchObject({ applied: 1 });
  });

  it('does nothing for an unknown trip', async () => {
    await expect(syncLegs('nope')).resolves.toBeUndefined();
  });

  it('can be debounced and cancelled', async () => {
    vi.useFakeTimers();
    const { seen } = watch();
    const id = create();
    scheduleLegSync(id);
    scheduleLegSync(id);
    cancelLegSync(id);
    await vi.advanceTimersByTimeAsync(5000);
    expect(seen).toHaveLength(0);
    scheduleLegSync(id);
    scheduleLegSync(id);
    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(() => expect(stopOf(id, 'boboli').leg).toBeDefined());
    expect(seen).toHaveLength(2);
    vi.useRealTimers();
  });
});

describe('useLegSync', () => {
  it('syncs on open and after edits, without looping', async () => {
    vi.useFakeTimers();
    const { seen } = watch();
    const id = create();
    const { result } = renderHook(() => useLegSync(id), { wrapper: StrictMode });
    await act(() => vi.advanceTimersByTimeAsync(700));
    await vi.waitFor(() => expect(stopOf(id, 'boboli').leg).toBeDefined());
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(seen).toHaveLength(2);
    expect(result.current.status).toBe('idle');

    act(
      () => void trips().applyOps(id, [{ op: 'remove_activity', activityId: 'lunch' }], { source: 'user' }),
    );
    await act(() => vi.advanceTimersByTimeAsync(700));
    await vi.waitFor(() => expect(stopOf(id, 'duomo').leg).toBeDefined());
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(seen).toHaveLength(3);
    vi.useRealTimers();
  });

  it('does not hammer a failing router', async () => {
    vi.useFakeTimers();
    const { seen } = watch(async () => new HttpResponse(null, { status: 500 }));
    const id = create();
    const { result } = renderHook(() => useLegSync(id));
    await act(() => vi.advanceTimersByTimeAsync(700));
    await vi.waitFor(() => expect(result.current.status).toBe('error'));
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(seen).toHaveLength(1);
    await act(() => result.current.retry());
    expect(seen).toHaveLength(2);
    vi.useRealTimers();
  });

  it('stops when the workspace is left', async () => {
    const { seen, aborted } = watch(async () => {
      await delay('infinite');
      return undefined;
    });
    const id = create();
    const { unmount } = renderHook(() => useLegSync(id));
    await waitFor(() => expect(seen).toHaveLength(1), { timeout: 3000 });
    unmount();
    await waitFor(() => expect(aborted).toEqual([0]));
    expect(status(id)?.status).toBe('idle');
  });
});

describe('the chosen travel mode', () => {
  const picked = (preferredMode: 'walk' | 'transit' | 'drive' | 'bicycle') => {
    const itinerary = sampleItinerary();
    // What storage keeps of a route it may not store: no options, only the traveler's pick.
    itinerary.days[0]!.activities[0]!.leg = { options: [], preferredMode };
    return create(itinerary);
  };

  it('is selected again when fresh options arrive, and stays recorded', async () => {
    const id = picked('drive');
    await syncLegs(id);
    expect(chosen(id, 'duomo')).toBe('drive');
    expect(stopOf(id, 'duomo').leg?.preferredMode).toBe('drive');
  });

  it('is remembered while the router does not offer it', async () => {
    const id = picked('bicycle');
    await syncLegs(id);
    expect(chosen(id, 'duomo')).toBe('walk');
    expect(stopOf(id, 'duomo').leg?.preferredMode).toBe('bicycle');
  });

  it('gives way to the previous selection, then to the default', async () => {
    const itinerary = sampleItinerary();
    itinerary.days[0]!.activities[0]!.leg = { options: transportOptions(), selectedOptionId: 'transit' };
    const id = create(itinerary);
    await syncLegs(id, { force: true });
    expect(chosen(id, 'duomo')).toBe('transit');
    expect(chosen(id, 'lunch')).toBe('walk');
  });

  it('is public transport where a walk is too long, or the car the traveler comes in', async () => {
    watch(async (body) =>
      HttpResponse.json({
        legs: body.legs.map((l) => ({
          id: l.id,
          options: transportOptions().map((o) => (o.mode === 'walk' ? { ...o, durationMinutes: 45 } : o)),
        })),
        provider: 'osrm',
      }),
    );
    const id = create();
    await syncLegs(id);
    expect(chosen(id, 'duomo')).toBe('transit');

    const { logistics, ...rest } = sampleItinerary();
    const road = create({
      ...rest,
      logistics: { ...logistics, arrival: { ...logistics.arrival, type: 'car' } },
    });
    await syncLegs(road);
    expect(chosen(road, 'duomo')).toBe('drive');
  });

  it('survives a reload of a trip with provider routes', async () => {
    watch(async (body) =>
      HttpResponse.json({
        legs: body.legs.map((l) => ({
          id: l.id,
          options: transportOptions().map((o) => ({ ...o, source: 'google' as const })),
        })),
        provider: 'google',
      }),
    );
    const id = create();
    await syncLegs(id);
    trips().applyOps(
      id,
      [{ op: 'update_activity', activityId: 'duomo', patch: { selectedTransportOptionId: 'drive' } }],
      { source: 'user' },
    );
    trips().rehydrate();
    expect(stopOf(id, 'duomo').leg).toEqual({ options: [], preferredMode: 'drive' });

    await syncLegs(id);
    expect(chosen(id, 'duomo')).toBe('drive');
  });
});

describe('after a failed request', () => {
  it('waits for a new journey or a retry, not for any change', async () => {
    vi.useFakeTimers();
    const { seen } = watch(async () => new HttpResponse(null, { status: 500 }));
    const id = create();
    const { result } = renderHook(() => useLegSync(id));
    await act(() => vi.advanceTimersByTimeAsync(700));
    await vi.waitFor(() => expect(result.current.status).toBe('error'));

    // Removing the last stop of a day creates no new journey.
    act(
      () => void trips().applyOps(id, [{ op: 'remove_activity', activityId: 'uffizi' }], { source: 'user' }),
    );
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(seen).toHaveLength(1);
    vi.useRealTimers();
  });
});

describe('an edit while journeys are being looked up', () => {
  it('leaves the edited day to be rescheduled by the next run', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const { seen } = watch(async (_body, n) => {
      if (n === 0) await held;
      return undefined;
    });
    const id = create();
    const first = syncLegs(id);
    await waitFor(() => expect(seen).toHaveLength(1));
    trips().applyOps(id, [{ op: 'remove_activity', activityId: 'lunch' }], { source: 'user' });
    release();
    await first;
    expect(trips().editedDays[id]).toEqual([1]);
  });
});
