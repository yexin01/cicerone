import { act, renderHook, waitFor } from '@testing-library/react';
import { delay } from 'msw';
import { http, HttpResponse } from 'msw/http';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

beforeEach(() => {
  resetDataLayer();
  // Before the fixture trip: a trip that is over is not verified again.
  vi.setSystemTime(new Date('2026-05-01T12:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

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

  it('drops a check once the stop is no longer what was checked', async () => {
    watch((itinerary) =>
      verifyResponse(itinerary, () => ({ openAtScheduledTime: true, hoursForDay: 'Fri 9-18' })),
    );
    const id = create();
    await hydrateTrip(id);
    const of = (activityId: string) => renderHook(() => useActivityCheck(id, activityId)).result;
    const lunch = of('lunch');
    const uffizi = of('uffizi');
    const duomo = of('duomo');
    act(() => {
      trips().applyOps(
        id,
        [
          {
            op: 'replace_activity',
            activityId: 'lunch',
            activity: {
              title: 'Osteria nuova',
              location: 'Via Nuova 1',
              type: 'food',
              time: '12:30',
              durationMinutes: 60,
            },
          },
          { op: 'update_activity', activityId: 'uffizi', patch: { time: '20:00' } },
          { op: 'move_activity', activityId: 'duomo', toDayNumber: 2 },
        ],
        { source: 'user' },
      );
    });
    expect(lunch.current).toBeUndefined();
    expect(duomo.current).toBeUndefined();
    // the day's hours still hold; whether it is open at the new time was never asked
    expect(uffizi.current).toEqual({ hoursForDay: 'Fri 9-18' });
  });

  it('keeps a check for a stop that verification tied to a place', async () => {
    watch((itinerary) =>
      verifyResponse(itinerary, (a) =>
        a.id === 'uffizi'
          ? { openAtScheduledTime: true, place: { provider: 'osm', id: 'node/1', name: 'Uffizi' } }
          : {},
      ),
    );
    const id = create();
    await hydrateTrip(id);
    expect(stopOf(id, 'uffizi').place?.id).toBe('node/1');
    const { result } = renderHook(() => useActivityCheck(id, 'uffizi'));
    expect(result.current).toEqual({ openAtScheduledTime: true });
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

  it('dates the stored place data only when the whole trip was looked up', async () => {
    watch((itinerary) => ({
      ...verifyResponse(itinerary, (a) => (a.id === 'uffizi' ? { warnings: [warning] } : {})),
      verifiedAt: undefined,
    }));
    const id = create(sampleItinerary({ verifiedAt: '2026-03-01T00:00:00Z' }));
    await hydrateTrip(id);
    // what was checked is shown, but the old date stays: the next opening checks again
    expect(stopOf(id, 'uffizi').warnings).toContainEqual(warning);
    expect(trips().trips[id]?.verifiedAt).toBe('2026-03-01T00:00:00Z');
  });

  const withHotel = (id = 'ChIJhotel') =>
    sampleItinerary({
      verifiedAt: '2026-05-01T00:00:00Z',
      logistics: {
        ...sampleItinerary().logistics,
        accommodation: {
          name: 'Hotel Arno',
          address: 'Lungarno 1',
          place: { provider: 'google', id, name: 'Hotel Arno' },
        },
      },
    });

  it('restores the position of the hotel, and only of the same hotel', async () => {
    const position = { lat: 43.7687, lng: 11.2531 };
    const { seen } = watch((itinerary) => ({ ...verifyResponse(itinerary), stayCoordinates: position }));
    const id = create(withHotel());
    // checked recently, but the hotel has no position: a verify call reads it again
    await hydrateTrip(id);
    expect(seen).toHaveLength(1);
    expect(trips().trips[id]?.logistics.accommodation.coordinates).toEqual(position);

    const hold = gate();
    watch(
      (itinerary) => ({ ...verifyResponse(itinerary), stayCoordinates: position }),
      () => hold.promise,
    );
    const other = create(withHotel('ChIJold'));
    const done = hydrateTrip(other);
    trips().applyBackground(other, (it) => {
      const copy = structuredClone(it);
      copy.logistics.accommodation.place = { provider: 'google', id: 'ChIJnew', name: 'Another hotel' };
      return copy;
    });
    hold.release();
    await done;
    expect(trips().trips[other]?.logistics.accommodation.coordinates).toBeUndefined();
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
      // Even a run that reports no stop at all is not repeated within the same opening.
      checks: [],
      verifiedAt: undefined,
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

  it('checks again on new dates, also when they are taken back', async () => {
    const { seen } = watch();
    const id = create();
    const { result } = renderHook(() => useTripHydration(id), { wrapper: StrictMode });
    await waitFor(() => expect(result.current.status).toBe('done'));

    const patch = { startDate: '2026-05-11' };
    act(() => void trips().applyOps(id, [{ op: 'update_trip', patch }], { source: 'user', label: 'x' }));
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(seen[1]!.days.map((d) => d.date)).toEqual(['2026-05-11', '2026-05-12']);
    await waitFor(() => expect(result.current.status).toBe('done'));

    act(() => void trips().undo(id));
    await waitFor(() => expect(seen).toHaveLength(3));
    await waitFor(() => expect(result.current.status).toBe('done'));

    // days that are over have no opening hours worth asking for
    const past = { startDate: '2026-04-01' };
    act(
      () => void trips().applyOps(id, [{ op: 'update_trip', patch: past }], { source: 'user', label: 'x' }),
    );
    await delay(50);
    expect(seen).toHaveLength(3);
  });

  it('starts when a trip appears', async () => {
    const { seen } = watch();
    const { result } = renderHook(() => useTripHydration('trip-florence'));
    expect(seen).toHaveLength(0);
    act(() => void create());
    await waitFor(() => expect(result.current.status).toBe('done'));
  });
});

describe('stored trips', () => {
  it('does not verify a trip that is over, but still fills in its journeys', async () => {
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    const { seen } = watch();
    const id = create();
    await hydrateTrip(id);
    await waitFor(() => expect(stopOf(id, 'duomo').leg).toBeDefined());
    expect(seen).toHaveLength(0);
  });

  it('keeps the chosen mode when verification finds the stop somewhere else', async () => {
    watch((itinerary) =>
      verifyResponse(itinerary, (a) => (a.id === 'lunch' ? { coordinates: { lat: 43.79, lng: 11.28 } } : {})),
    );
    const itinerary = sampleItinerary();
    itinerary.days[0]!.activities[0]!.leg = { options: [], preferredMode: 'drive' };
    const id = create(itinerary);
    await hydrateTrip(id);

    await waitFor(() => expect(stopOf(id, 'duomo').leg?.options).toHaveLength(3));
    expect(stopOf(id, 'duomo').leg).toMatchObject({ selectedOptionId: 'drive', preferredMode: 'drive' });
  });
});
