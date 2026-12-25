import { act, renderHook, waitFor } from '@testing-library/react';
import { delay } from 'msw';
import { http, HttpResponse } from 'msw/http';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { API_PATHS, VerifyRequestSchema } from '../../../shared/api.ts';
import type { VerifyResponse } from '../../../shared/api.ts';
import type { Activity, Itinerary } from '../../../shared/schemas.ts';
import {
  resetDataLayer,
  sampleItinerary,
  url,
  setupMswServer,
  verifyResponse,
} from '../../test/msw/server.ts';
import { useTripsStore } from '../stores/trips.ts';
import { hydrateTrip, useActivityCheck, useHydrationStore, useTripHydration } from './hydrate.ts';
import { syncLegs } from './legSync.ts';

const server = setupMswServer();

beforeEach(resetDataLayer);

const trips = () => useTripsStore.getState();
const create = (itinerary: Itinerary = sampleItinerary()) => trips().createTrip(itinerary);
const stopOf = (tripId: string, activityId: string): Activity =>
  trips()
    .trips[tripId]!.days.flatMap((d) => d.activities)
    .find((a) => a.id === activityId)!;
const status = (tripId: string) => useHydrationStore.getState().byTrip[tripId];

function watch(
  answer: (itinerary: Itinerary) => VerifyResponse = (itinerary) => verifyResponse(itinerary),
  before: () => Promise<unknown> = () => Promise.resolve(),
) {
  const seen: Itinerary[] = [];
  const aborted: boolean[] = [];
  server.use(
    http.post(url(API_PATHS.tripsVerify), async ({ request }) => {
      const { itinerary } = VerifyRequestSchema.parse(await request.json());
      seen.push(itinerary);
      request.signal.addEventListener('abort', () => aborted.push(true));
      await before();
      return HttpResponse.json(answer(itinerary));
    }),
  );
  return { seen, aborted };
}

const gate = () => {
  let release = () => {};
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
};

const warning = { code: 'closed' as const, message: 'Closed on Mondays', severity: 'error' as const };

describe('hydrateTrip', () => {
  it('merges what verification found, without an undo step', async () => {
    watch((itinerary) => ({
      ...verifyResponse(itinerary, (a) =>
        a.id === 'uffizi'
          ? {
              warnings: [warning],
              place: { provider: 'google', id: 'ChIJuffizi', name: 'Uffizi Galleries' },
              coordinates: { lat: 43.76781, lng: 11.25531 },
              googleMapsUrl: 'https://maps.google.com/?cid=1',
              openAtScheduledTime: false,
              hoursForDay: 'Mon closed',
            }
          : {},
      ),
      tripWarnings: [{ code: 'weather', message: 'Hot week', severity: 'info' }],
    }));
    const id = create();
    await hydrateTrip(id);

    expect(stopOf(id, 'uffizi')).toMatchObject({
      verification: 'verified',
      warnings: [warning],
      place: { id: 'ChIJuffizi' },
      googleMapsUrl: 'https://maps.google.com/?cid=1',
    });
    expect(trips().trips[id]?.verifiedAt).toBe('2026-05-01T10:00:00.000Z');
    expect(trips().serverWarnings[id]).toHaveLength(1);
    expect(trips().canUndo(id)).toBe(false);
    expect(status(id)).toMatchObject({
      status: 'done',
      checks: { uffizi: { openAtScheduledTime: false, hoursForDay: 'Mon closed' } },
    });
    const { result } = renderHook(() => useActivityCheck(id, 'uffizi'));
    expect(result.current?.hoursForDay).toBe('Mon closed');
  });

  it('keeps the closed warning through later edits of other stops', async () => {
    watch((itinerary) =>
      verifyResponse(itinerary, (a) => (a.id === 'uffizi' ? { warnings: [warning] } : {})),
    );
    const id = create();
    await hydrateTrip(id);
    trips().applyOps(id, [{ op: 'update_activity', activityId: 'duomo', patch: { title: 'X' } }], {
      source: 'user',
    });
    expect(stopOf(id, 'uffizi').warnings).toContainEqual(warning);
  });

  it('then fills in the travel legs', async () => {
    const id = create();
    await hydrateTrip(id);
    await waitFor(() => expect(stopOf(id, 'duomo').leg).toBeDefined());
  });

  it('verifies only what needs it, unless asked to', async () => {
    const { seen } = watch();
    const id = create(sampleItinerary({ verifiedAt: '2026-05-01T00:00:00Z' }));
    await hydrateTrip(id);
    expect(seen).toHaveLength(0);
    await waitFor(() => expect(stopOf(id, 'duomo').leg).toBeDefined());
    await hydrateTrip(id, { force: true });
    expect(seen).toHaveLength(1);
  });

  it('does not send route geometry', async () => {
    const { seen } = watch();
    const id = create();
    await syncLegs(id);
    trips().applyBackground(id, (it) => {
      const copy = structuredClone(it);
      copy.days[0]!.activities[0]!.leg!.options[0]!.polyline = 'geometry';
      return copy;
    });
    await hydrateTrip(id);
    expect(JSON.stringify(seen[0])).not.toContain('geometry');
  });

  it('ignores the result for a stop that changed meanwhile', async () => {
    const hold = gate();
    const { seen } = watch(
      (itinerary) => verifyResponse(itinerary, () => ({ warnings: [warning] })),
      () => hold.promise,
    );
    const id = create();
    const done = hydrateTrip(id);
    await waitFor(() => expect(seen).toHaveLength(1));
    trips().applyOps(id, [{ op: 'update_activity', activityId: 'uffizi', patch: { title: 'Bargello' } }], {
      source: 'user',
    });
    hold.release();
    await done;
    expect(stopOf(id, 'uffizi').warnings ?? []).not.toContainEqual(warning);
    expect(stopOf(id, 'duomo').warnings).toContainEqual(warning);
    // Undoing the rename brings back the stop that was checked, with its result.
    trips().undo(id);
    expect(stopOf(id, 'uffizi').warnings).toContainEqual(warning);
  });

  it('reports a failure and leaves the trip usable, with legs', async () => {
    server.use(http.post(url(API_PATHS.tripsVerify), () => new HttpResponse(null, { status: 502 })));
    const id = create();
    await expect(hydrateTrip(id)).resolves.toBeUndefined();
    expect(status(id)?.status).toBe('error');
    expect(status(id)?.error?.code).toBe('upstream_error');
    await waitFor(() => expect(stopOf(id, 'duomo').leg).toBeDefined());
  });

  it('works on a trip that is only being viewed', async () => {
    const id = trips().openEphemeralTrip(sampleItinerary());
    await hydrateTrip(id);
    expect(trips().trips[id]?.verifiedAt).toBeDefined();
    expect(trips().order).toEqual([]);
  });
});

describe('useTripHydration', () => {
  it('runs once per opening, also under StrictMode', async () => {
    const { seen } = watch((itinerary) => ({
      ...verifyResponse(itinerary),
      // A provider that finds nothing leaves `verifiedAt` set all the same.
      checks: [],
    }));
    const id = create();
    const { result, rerender } = renderHook(() => useTripHydration(id), { wrapper: StrictMode });
    await waitFor(() => expect(result.current.status).toBe('done'));
    rerender();
    act(() => void trips().touchOpened(id));
    expect(seen).toHaveLength(1);

    await act(() => result.current.recheck());
    expect(seen).toHaveLength(2);
  });

  it('is abandoned when the workspace is left', async () => {
    const { seen, aborted } = watch(undefined, () => delay('infinite'));
    const id = create();
    const { unmount } = renderHook(() => useTripHydration(id));
    await waitFor(() => expect(seen).toHaveLength(1));
    unmount();
    await waitFor(() => expect(aborted).toHaveLength(1));
    expect(status(id)?.status).toBe('idle');
    expect(trips().trips[id]?.verifiedAt).toBeUndefined();
  });

  it('starts when a trip appears', async () => {
    const { seen } = watch();
    const { result } = renderHook(() => useTripHydration('trip-florence'));
    expect(seen).toHaveLength(0);
    act(() => void create());
    await waitFor(() => expect(result.current.status).toBe('done'));
  });
});
