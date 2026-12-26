import { renderHook, act as reactAct } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act as stop, day, leg, option, trip } from '../../../shared/__fixtures__/builders.ts';
import { describeOps } from '../../../shared/engine/ops.ts';
import type * as StorageModule from '../../../shared/storage.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { sampleItinerary } from '../../test/msw/fixtures.ts';
import { createMemoryStorage } from './persistence.ts';
import type { StorageLike } from './persistence.ts';
import {
  HISTORY_LIMIT,
  LEGACY_IMPORTED_KEY,
  LEGACY_TRIPS_KEY,
  READ_ONLY_MESSAGE,
  TRIPS_STORAGE_KEY,
  createTripsStore,
  listTrips,
  tripWarningsOf,
  useTripBudget,
  useTripHistory,
  useTripList,
  useTripsStore,
} from './trips.ts';

vi.mock('../../../shared/storage.ts', async (importOriginal) => {
  const original = await importOriginal<typeof StorageModule>();
  return {
    ...original,
    /** The real rules, with a way to make them fail. */
    sanitizeForStorage: (itinerary: Itinerary, opts: { now: string }): Itinerary => {
      if (itinerary.days.some((d) => d.activities.some((a) => a.title === 'explode'))) {
        throw new Error('cannot sanitise');
      }
      return original.sanitizeForStorage(itinerary, opts);
    },
  };
});

let clock = Date.parse('2026-05-01T08:00:00.000Z');
const now = () => new Date((clock += 1000));
const open = (storage: StorageLike = createMemoryStorage()) =>
  createTripsStore({ storage, now, listen: false });
type Store = ReturnType<typeof open>;

const stored = (storage: StorageLike) =>
  JSON.parse(storage.getItem(TRIPS_STORAGE_KEY) ?? '{"trips":{}}') as {
    version: number;
    trips: Record<string, { itinerary: Itinerary; meta: Record<string, unknown>; rev: number }>;
    order: string[];
    deleted: Record<string, number>;
  };

const tripIn = (store: Store, id: string) => store.getState().trips[id]!;
const stopIn = (store: Store, id: string, activityId: string) =>
  tripIn(store, id)
    .days.flatMap((d) => d.activities)
    .find((a) => a.id === activityId)!;

const rename = (activityId: string, title: string) =>
  [{ op: 'update_activity', activityId, patch: { title } }] as const;

const editTitle = (store: Store, id: string, activityId: string, title: string) =>
  store.getState().applyOps(id, [...rename(activityId, title)], { source: 'user' });

beforeEach(() => {
  clock = Date.parse('2026-05-01T08:00:00.000Z');
  localStorage.clear();
});

describe('creating, listing and removing trips', () => {
  it('stores a trip and reads it back after a reload', () => {
    const storage = createMemoryStorage();
    const first = open(storage);
    const id = first.getState().createTrip(sampleItinerary());

    const second = open(storage);
    expect(second.getState().hydrated).toBe(true);
    expect(second.getState().order).toEqual([id]);
    expect(tripIn(second, id)).toEqual(tripIn(first, id));
    expect(second.getState().meta[id]).toMatchObject({ origin: 'local' });
    expect(second.getState().meta[id]?.createdAt).toBeDefined();
    expect(stored(storage).version).toBe(1);
  });

  it('gives a second trip with the same id a new one', () => {
    const store = open();
    const a = store.getState().createTrip(sampleItinerary());
    const b = store.getState().createTrip(sampleItinerary());
    expect(a).toBe('trip-florence');
    expect(b).not.toBe(a);
    expect(store.getState().order).toEqual([b, a]);
  });

  it('never uses an id that collides with the object prototype', () => {
    const store = open();
    for (const bad of ['__proto__', 'constructor', 'toString']) {
      const id = store.getState().createTrip(sampleItinerary({ id: bad }));
      expect(id).not.toBe(bad);
      expect(tripIn(store, id).destination).toBe('Florence');
    }
  });

  it('deletes and restores a trip in place, with its history', () => {
    const storage = createMemoryStorage();
    const store = open(storage);
    const a = store.getState().createTrip(sampleItinerary({ id: 'a' }));
    const b = store.getState().createTrip(sampleItinerary({ id: 'b' }));
    editTitle(store, a, 'duomo', 'Cathedral');

    const handle = store.getState().deleteTrip(a);
    expect(store.getState().order).toEqual([b]);
    expect(stored(storage).trips[a]).toBeUndefined();
    expect(stored(storage).deleted[a]).toBeGreaterThan(0);

    handle.restore();
    handle.restore();
    expect(store.getState().order).toEqual([b, a]);
    expect(store.getState().canUndo(a)).toBe(true);
    expect(open(storage).getState().trips[a]).toBeDefined();
  });

  it('keeps both versions when a deleted trip has come back changed before Undo', () => {
    const store = open();
    const id = store.getState().createTrip(sampleItinerary());
    const synced = tripIn(store, id);
    editTitle(store, id, 'duomo', 'Cathedral');
    const { restore } = store.getState().deleteTrip(id);
    expect(store.getState().importTrips([synced]).imported).toEqual([id]);

    restore();
    expect(store.getState().order).toHaveLength(2);
    const copy = store.getState().order.find((other) => other !== id)!;
    expect(stopIn(store, copy, 'duomo').title).toBe('Cathedral');
    expect(stopIn(store, id, 'duomo').title).not.toBe('Cathedral');
  });

  it('duplicates a trip without its cloud link', () => {
    const store = open();
    const id = store.getState().createTrip(sampleItinerary());
    store.getState().setTripMeta(id, { cloud: { id: 'c1', syncedAt: '2026-05-01T00:00:00Z' } });
    const copy = store.getState().duplicateTrip(id)!;
    expect(copy).not.toBe(id);
    expect(tripIn(store, copy).title).toBe('Two days in Florence (copy)');
    expect(store.getState().meta[copy]?.cloud).toBeUndefined();
    expect(store.getState().duplicateTrip('missing')).toBeNull();
  });

  it('imports trips, skipping rubbish and exact duplicates, and revives deleted ones', () => {
    const store = open();
    const id = store.getState().createTrip(sampleItinerary());
    const same = tripIn(store, id);
    const changed = { ...same, title: 'Other' };
    const result = store.getState().importTrips([same, changed, { nonsense: true }, null]);
    expect(result.skipped).toBe(3);
    expect(result.imported).toHaveLength(1);
    expect(result.imported[0]).not.toBe(id);

    store.getState().deleteTrip(id);
    expect(store.getState().importTrips([same]).imported).toEqual([id]);
    expect(tripIn(store, id)).toBeDefined();
  });

  it('lists trips by when they were last opened, without reloading the list on unrelated changes', () => {
    reactAct(() => useTripsStore.getState().rehydrate());
    const { result } = renderHook(() => useTripList());
    let first = '';
    let second = '';
    reactAct(() => {
      first = useTripsStore.getState().createTrip(sampleItinerary({ id: 'first' }));
      second = useTripsStore.getState().createTrip(sampleItinerary({ id: 'second' }));
    });
    expect(result.current.map((e) => e.id)).toEqual([second, first]);

    vi.useFakeTimers({ now: Date.now() + 60_000 });
    reactAct(() => useTripsStore.getState().touchOpened(first));
    vi.useRealTimers();
    expect(result.current.map((e) => e.id)).toEqual([first, second]);

    const list = result.current;
    reactAct(() => useTripsStore.getState().setServerWarnings(first, []));
    expect(result.current).toBe(list);
  });
});

describe('persistence', () => {
  const google = () =>
    trip([
      [
        stop('a', '09:00', {
          place: { provider: 'google', id: 'ChIJa', name: 'Secret name' },
          coordinates: { lat: 43.77, lng: 11.25 },
          leg: leg(option('walk', 10, { source: 'google' })),
        }),
        stop('b', '11:00'),
      ],
    ]);

  it('writes only sanitised data and keeps the view-time data in memory', () => {
    const storage = createMemoryStorage();
    const store = open(storage);
    const id = store.getState().createTrip(google());

    expect(stopIn(store, id, 'a').place?.name).toBe('Secret name');
    expect(stopIn(store, id, 'a').coordinates).toBeDefined();
    const raw = storage.getItem(TRIPS_STORAGE_KEY)!;
    expect(raw).not.toContain('Secret name');
    expect(raw).not.toContain('43.77');
    expect(raw).not.toContain('"google","summary"');
    expect(stored(storage).trips[id]?.itinerary.days[0]?.activities[0]?.leg).toBeUndefined();

    // Background data and edits are sanitised the same way.
    store.getState().applyBackground(id, (it) => ({ ...it, verifiedAt: '2026-05-01T00:00:00Z' }));
    editTitle(store, id, 'b', 'Lunch');
    store.getState().undo(id);
    expect(storage.getItem(TRIPS_STORAGE_KEY)).not.toContain('Secret name');
  });

  it('never writes a trip that could not be sanitised', () => {
    const storage = createMemoryStorage();
    const store = open(storage);
    const id = store.getState().createTrip(sampleItinerary());
    editTitle(store, id, 'duomo', 'explode');

    expect(store.getState().persistError?.kind).toBe('serialize');
    expect(stored(storage).trips[id]?.itinerary.days[0]?.activities[0]?.title).toBe('Duomo');
    expect(stopIn(store, id, 'duomo').title).toBe('explode');

    editTitle(store, id, 'duomo', 'Fine again');
    expect(store.getState().persistError).toBeNull();
    expect(stored(storage).trips[id]?.itinerary.days[0]?.activities[0]?.title).toBe('Fine again');
  });

  it('reports a full storage and keeps working in memory', () => {
    const storage = createMemoryStorage();
    let full = false;
    const flaky: StorageLike = {
      getItem: (key) => storage.getItem(key),
      removeItem: (key) => storage.removeItem(key),
      setItem: (key, value) => {
        if (full) throw new DOMException('full', 'QuotaExceededError');
        storage.setItem(key, value);
      },
    };
    const store = open(flaky);
    const a = store.getState().createTrip(sampleItinerary({ id: 'a' }));
    full = true;
    const b = store.getState().createTrip(sampleItinerary({ id: 'b' }));
    editTitle(store, a, 'duomo', 'Cathedral');

    expect(store.getState().persistError?.kind).toBe('quota');
    expect(store.getState().order).toEqual([b, a]);
    expect(stopIn(store, a, 'duomo').title).toBe('Cathedral');

    // Looking at the storage again is enough: no further edit is needed.
    full = false;
    store.getState().syncFromStorage();
    expect(store.getState().persistError).toBeNull();
    const reopened = open(flaky);
    expect(reopened.getState().order).toEqual([b, a]);
    expect(stopIn(reopened, a, 'duomo').title).toBe('Cathedral');
  });

  it('works without any storage and says so', () => {
    const store = createTripsStore({ storage: null, now, listen: false });
    const id = store.getState().createTrip(sampleItinerary());
    expect(tripIn(store, id)).toBeDefined();
    expect(store.getState().persistError?.kind).toBe('unavailable');
  });

  it('skips unreadable entries, counts them, and does not destroy them', () => {
    const storage = createMemoryStorage();
    const seed = open(storage);
    const id = seed.getState().createTrip(sampleItinerary());
    const envelope = stored(storage) as unknown as { trips: Record<string, unknown>; order: string[] };
    envelope.trips.broken = { itinerary: { nothing: 'here' } };
    envelope.order.push('broken');
    storage.setItem(TRIPS_STORAGE_KEY, JSON.stringify(envelope));

    const store = open(storage);
    expect(store.getState().order).toEqual([id]);
    expect(store.getState().skippedEntries).toBe(1);
    editTitle(store, id, 'duomo', 'Cathedral');
    expect(stored(storage).trips.broken).toEqual({ itinerary: { nothing: 'here' } });
  });

  it('repairs an entry that no longer matches the schema', () => {
    const storage = createMemoryStorage();
    open(storage).getState().createTrip(sampleItinerary());
    const envelope = stored(storage);
    const record = envelope.trips['trip-florence']!;
    (record.itinerary.days[0]!.activities[0] as { type: string }).type = 'sightseeing';
    record.meta.origin = 'mars';
    storage.setItem(TRIPS_STORAGE_KEY, JSON.stringify(envelope));

    const store = open(storage);
    expect(store.getState().order).toEqual(['trip-florence']);
    expect(store.getState().meta['trip-florence']?.origin).toBe('local');
    expect(store.getState().skippedEntries).toBe(0);
  });

  it('backs up a corrupted envelope before writing over it', () => {
    const storage = createMemoryStorage({ [TRIPS_STORAGE_KEY]: '{"trips":' });
    const store = open(storage);
    expect(store.getState().order).toEqual([]);
    expect(store.getState().skippedEntries).toBe(1);
    expect(storage.getItem(`${TRIPS_STORAGE_KEY}.corrupt`)).toBe('{"trips":');
    store.getState().createTrip(sampleItinerary());
    expect(open(storage).getState().order).toEqual(['trip-florence']);
  });

  it('shows data of a newer version but never overwrites it', () => {
    const seed = createMemoryStorage();
    open(seed).getState().createTrip(sampleItinerary());
    const newer = JSON.stringify({ ...stored(seed), version: 2 });
    const storage = createMemoryStorage({ [TRIPS_STORAGE_KEY]: newer });

    const store = open(storage);
    expect(store.getState().order).toEqual(['trip-florence']);
    expect(store.getState().persistError?.kind).toBe('newer_version');
    store.getState().createTrip(sampleItinerary({ id: 'other' }));
    expect(storage.getItem(TRIPS_STORAGE_KEY)).toBe(newer);
  });

  it('does not write over a trip a newer version converted, in a tab that was open before', () => {
    const storage = createMemoryStorage();
    const old = open(storage);
    old.getState().createTrip(sampleItinerary());
    old.getState().createTrip(sampleItinerary({ id: 'other' }));
    // Another tab has the next version of the app, which keeps its trips in another form.
    const envelope = stored(storage);
    const trip = envelope.trips['trip-florence']!;
    trip.itinerary = { ...trip.itinerary, schemaVersion: 3, stages: ['new'] } as unknown as Itinerary;
    trip.rev += 60_000;
    storage.setItem(TRIPS_STORAGE_KEY, JSON.stringify(envelope));

    old.getState().setTripMeta('other', { archived: true });
    expect(storage.getItem(TRIPS_STORAGE_KEY)).toBe(JSON.stringify(envelope));
    expect(old.getState().persistError?.kind).toBe('newer_version');
  });

  it('keeps what it does not know in trips it does not change, also on a later day', () => {
    const storage = createMemoryStorage();
    const old = open(storage);
    old.getState().createTrip(sampleItinerary());
    old.getState().createTrip(sampleItinerary({ id: 'other' }));
    // Another tab runs a newer build, which has one more optional field.
    const envelope = stored(storage);
    const trip = envelope.trips['trip-florence']!;
    trip.itinerary = { ...trip.itinerary, mood: 'calm' } as Itinerary;
    trip.rev += 1;
    storage.setItem(TRIPS_STORAGE_KEY, JSON.stringify(envelope));

    const reloaded = open(storage);
    for (const store of [old, reloaded]) {
      store.getState().setTripMeta('other', { archived: true });
      expect(stored(storage).trips['trip-florence']!.itinerary).toHaveProperty('mood', 'calm');
      clock += 36 * 60 * 60 * 1000;
      store.getState().setTripMeta('other', { archived: false });
      expect(stored(storage).trips['trip-florence']!.itinerary).toHaveProperty('mood', 'calm');
    }
  });
});

describe('legacy trips', () => {
  const plan = (id: string, destination: string) => ({
    id,
    destination,
    totalBudget: 500,
    currency: '€',
    days: [
      {
        date: '2025-03-01',
        dayNumber: 1,
        activities: [
          {
            id: `${id}-1`,
            time: '10:00',
            title: 'Walk around',
            description: '',
            location: destination,
            type: 'culture',
            durationMinutes: 60,
            estimatedCost: 0,
            isLocked: false,
            feedback: 'neutral',
          },
        ],
      },
    ],
  });

  it('imports them once, in order, and leaves the old key alone', () => {
    const legacy = JSON.stringify([
      plan('1741000000000', 'Rome'),
      plan('1740000000000', 'Paris'),
      { junk: true },
    ]);
    const storage = createMemoryStorage({ [LEGACY_TRIPS_KEY]: legacy });

    const store = open(storage);
    const destinations = listTrips(store.getState()).map((e) => e.trip.destination);
    expect(destinations).toEqual(['Rome', 'Paris']);
    expect(store.getState().skippedEntries).toBe(1);
    expect(storage.getItem(LEGACY_TRIPS_KEY)).toBe(legacy);
    expect(storage.getItem(LEGACY_IMPORTED_KEY)).not.toBeNull();

    store.getState().deleteTrip('1741000000000');
    expect(open(storage).getState().order).toEqual(['1740000000000']);
  });

  it('tries again next time when the import could not be saved', () => {
    const base = createMemoryStorage({ [LEGACY_TRIPS_KEY]: JSON.stringify([plan('1', 'Rome')]) });
    const full: StorageLike = {
      getItem: (key) => base.getItem(key),
      removeItem: (key) => base.removeItem(key),
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    };
    expect(open(full).getState().order).toEqual(['1']);
    expect(base.getItem(LEGACY_IMPORTED_KEY)).toBeNull();
    expect(open(base).getState().order).toEqual(['1']);
    expect(base.getItem(LEGACY_IMPORTED_KEY)).not.toBeNull();
  });
});

describe('two tabs', () => {
  const twoTabs = () => {
    const storage = createMemoryStorage();
    const a = open(storage);
    const id = a.getState().createTrip(sampleItinerary());
    const b = open(storage);
    return { storage, a, b, id };
  };

  it('does not lose either tab’s changes when neither has seen the storage event yet', () => {
    const { storage, a, b, id } = twoTabs();
    const other = a.getState().createTrip(sampleItinerary({ id: 'from-a' }));
    editTitle(b, id, 'duomo', 'Cathedral');
    const third = b.getState().createTrip(sampleItinerary({ id: 'from-b' }));

    const fresh = open(storage);
    expect(fresh.getState().order.sort()).toEqual([third, other, id].sort());
    expect(stopIn(fresh, id, 'duomo').title).toBe('Cathedral');
  });

  it('applies an edit on top of the other tab’s edit of the same trip', () => {
    const { storage, a, b, id } = twoTabs();
    editTitle(a, id, 'duomo', 'Cathedral');
    editTitle(b, id, 'uffizi', 'Uffizi Gallery');
    const fresh = open(storage);
    expect(stopIn(fresh, id, 'duomo').title).toBe('Cathedral');
    expect(stopIn(fresh, id, 'uffizi').title).toBe('Uffizi Gallery');
  });

  it('drops undo history that would revert the other tab, keeping view data in memory', () => {
    const { a, b, id } = twoTabs();
    editTitle(a, id, 'duomo', 'Cathedral');
    a.getState().applyBackground(id, (it) => ({
      ...it,
      days: it.days.map((d) => ({
        ...d,
        activities: d.activities.map((x) =>
          x.id === 'lunch' ? { ...x, place: { provider: 'google' as const, id: 'ChIJ', name: 'Mario' } } : x,
        ),
      })),
    }));
    b.getState().syncFromStorage();
    editTitle(b, id, 'uffizi', 'Gallery');
    a.getState().syncFromStorage();

    expect(stopIn(a, id, 'uffizi').title).toBe('Gallery');
    expect(stopIn(a, id, 'lunch').place?.name).toBe('Mario');
    expect(a.getState().canUndo(id)).toBe(false);
  });

  it('keeps the undo history when the other tab only opened the trip or fetched data', () => {
    const { a, b, id } = twoTabs();
    editTitle(a, id, 'duomo', 'Cathedral');
    b.getState().syncFromStorage();
    b.getState().touchOpened(id);
    b.getState().applyBackground(id, (it) => ({ ...it, verifiedAt: '2026-05-01T00:00:00Z' }));
    a.getState().syncFromStorage();
    expect(a.getState().canUndo(id)).toBe(true);
    expect(tripIn(a, id).verifiedAt).toBe('2026-05-01T00:00:00Z');
  });

  it('respects a deletion, and does not resurrect the trip', () => {
    const { storage, a, b, id } = twoTabs();
    a.getState().deleteTrip(id);
    expect(editTitle(b, id, 'duomo', 'Cathedral')).toBeNull();
    expect(b.getState().order).toEqual([]);
    b.getState().createTrip(sampleItinerary({ id: 'other' }));
    expect(open(storage).getState().order).toEqual(['other']);
  });

  it('follows the storage event', () => {
    const a = createTripsStore({ now });
    const b = createTripsStore({ now, listen: false });
    const id = b.getState().createTrip(sampleItinerary());
    window.dispatchEvent(new StorageEvent('storage', { key: TRIPS_STORAGE_KEY }));
    expect(a.getState().order).toEqual([id]);
  });
});

describe('applyOps', () => {
  it('records one labelled undo step, stamps the trip and merges warnings', () => {
    const storage = createMemoryStorage();
    const store = open(storage);
    const id = store.getState().createTrip(sampleItinerary());
    const before = tripIn(store, id);
    const ops = [{ op: 'update_activity' as const, activityId: 'duomo', patch: { durationMinutes: 780 } }];

    const result = store.getState().applyOps(id, ops, { source: 'user' })!;

    expect(result.applied).toBe(1);
    expect(result.errors).toEqual([]);
    expect(result.itinerary).toBe(tripIn(store, id));
    expect(tripIn(store, id).updatedAt).not.toBe(before.updatedAt);
    expect(store.getState().meta[id]?.updatedAt).toBe(tripIn(store, id).updatedAt);
    expect(store.getState().lastUndoLabel(id)).toBe(describeOps(before, ops)[0]);
    const codes = tripIn(store, id)
      .days[0]!.activities.flatMap((a) => a.warnings ?? [])
      .map((w) => w.code);
    expect(codes).toContain('outside_day_window');
    expect(stored(storage).trips[id]?.itinerary).toEqual(tripIn(store, id));
  });

  it('records nothing for a change that changes nothing', () => {
    const storage = createMemoryStorage();
    const store = open(storage);
    const id = store.getState().createTrip(sampleItinerary());
    const before = tripIn(store, id);
    const raw = storage.getItem(TRIPS_STORAGE_KEY);

    const result = editTitle(store, id, 'duomo', 'Duomo')!;

    expect(result.itinerary).toBe(before);
    expect(tripIn(store, id)).toBe(before);
    expect(store.getState().canUndo(id)).toBe(false);
    expect(storage.getItem(TRIPS_STORAGE_KEY)).toBe(raw);
  });

  it('applies what it can and reports the rest', () => {
    const store = open();
    const id = store.getState().createTrip(sampleItinerary());
    const result = store.getState().applyOps(
      id,
      [
        { op: 'remove_activity', activityId: 'nope' },
        { op: 'remove_activity', activityId: 'lunch' },
      ],
      { source: 'user', label: 'Tidy up' },
    )!;
    expect(result.applied).toBe(1);
    expect(result.errors.map((e) => e.index)).toEqual([0]);
    expect(store.getState().lastUndoLabel(id)).toBe('Tidy up');
  });

  it('keeps every other time when the caller has worked out the day', () => {
    const store = open();
    const id = store.getState().createTrip(sampleItinerary());
    const times = () => tripIn(store, id).days[0]!.activities.map((a) => a.time);
    const before = times();
    const ops = [{ op: 'update_activity' as const, activityId: 'duomo', patch: { durationMinutes: 240 } }];
    store.getState().applyOps(id, ops, { source: 'user', retime: false });
    expect(times()).toEqual(before);
    // Travel times that arrive later re-time the days listed here.
    expect(store.getState().editedDays[id] ?? []).toEqual([]);

    store.getState().undo(id);
    store.getState().applyOps(id, ops, { source: 'user' });
    expect(times()).not.toEqual(before);
    expect(store.getState().editedDays[id]).toEqual([1]);
  });

  it('makes the assistant respect locks', () => {
    const store = open();
    const itinerary = sampleItinerary();
    itinerary.days[0]!.activities[0]!.isLocked = true;
    const id = store.getState().createTrip(itinerary);
    const remove = [{ op: 'remove_activity' as const, activityId: 'duomo' }];

    const refused = store.getState().applyOps(id, remove, { source: 'assistant', respectLocks: false })!;
    expect(refused.applied).toBe(0);
    expect(refused.errors).toHaveLength(1);
    expect(store.getState().canUndo(id)).toBe(false);
  });

  it('returns null for an unknown trip', () => {
    expect(open().getState().applyOps('nope', [], { source: 'user' })).toBeNull();
  });
});

describe('undo and redo', () => {
  it('walks back and forth, and a new edit clears redo', () => {
    const store = open();
    const id = store.getState().createTrip(sampleItinerary());
    editTitle(store, id, 'duomo', 'One');
    editTitle(store, id, 'duomo', 'Two');

    expect(store.getState().undo(id)).toContain('One');
    expect(stopIn(store, id, 'duomo').title).toBe('One');
    store.getState().undo(id);
    expect(stopIn(store, id, 'duomo').title).toBe('Duomo');
    expect(store.getState().undo(id)).toBeNull();
    store.getState().redo(id);
    expect(stopIn(store, id, 'duomo').title).toBe('One');
    expect(store.getState().canRedo(id)).toBe(true);

    editTitle(store, id, 'duomo', 'Three');
    expect(store.getState().canRedo(id)).toBe(false);
    expect(store.getState().redo(id)).toBeNull();
  });

  it(`keeps at most ${HISTORY_LIMIT} steps`, () => {
    const store = open();
    const id = store.getState().createTrip(sampleItinerary());
    for (let i = 0; i < HISTORY_LIMIT + 10; i += 1) editTitle(store, id, 'duomo', `Title ${i}`);
    expect(store.getState().history[id]?.past).toHaveLength(HISTORY_LIMIT);
  });

  it('keeps background data when undoing and redoing older edits', () => {
    const store = open();
    const id = store.getState().createTrip(sampleItinerary());
    editTitle(store, id, 'duomo', 'Cathedral');
    editTitle(store, id, 'lunch', 'Lunch');
    store.getState().undo(id);

    store.getState().applyBackground(id, (it) => ({ ...it, verifiedAt: '2026-05-01T12:00:00Z' }));
    expect(store.getState().history[id]?.past).toHaveLength(1);

    store.getState().undo(id);
    expect(stopIn(store, id, 'duomo').title).toBe('Duomo');
    expect(tripIn(store, id).verifiedAt).toBe('2026-05-01T12:00:00Z');
    store.getState().redo(id);
    store.getState().redo(id);
    expect(stopIn(store, id, 'lunch').title).toBe('Lunch');
    expect(tripIn(store, id).verifiedAt).toBe('2026-05-01T12:00:00Z');
  });

  it('treats a replacement as one step, or clears history when told not to record it', () => {
    const store = open();
    const id = store.getState().createTrip(sampleItinerary());
    editTitle(store, id, 'duomo', 'Cathedral');
    const next = { ...tripIn(store, id), title: 'Refined' };
    store.getState().replaceTrip(id, next, { label: 'Refine' });
    expect(store.getState().lastUndoLabel(id)).toBe('Refine');
    store.getState().undo(id);
    expect(tripIn(store, id).title).toBe('Two days in Florence');

    store.getState().replaceTrip(id, { ...next, title: 'From the cloud' }, { history: false });
    expect(store.getState().canUndo(id)).toBe(false);
    expect(store.getState().canRedo(id)).toBe(false);
    expect(store.getState().replaceTrip('missing', next)).toBe(false);
  });

  it('exposes labels to components', () => {
    reactAct(() => useTripsStore.getState().rehydrate());
    let id = '';
    reactAct(() => {
      id = useTripsStore.getState().createTrip(sampleItinerary());
    });
    const { result } = renderHook(() => useTripHistory(id));
    expect(result.current).toEqual({ canUndo: false, canRedo: false, undoLabel: null, redoLabel: null });
    reactAct(() => void useTripsStore.getState().applyOps(id, [...rename('duomo', 'X')], { source: 'user' }));
    expect(result.current.canUndo).toBe(true);
    expect(result.current.undoLabel).toContain('Duomo');
  });
});

describe('proposals', () => {
  const addGelato = {
    id: 'change-1',
    summary: 'Add a gelato stop',
    ops: [
      {
        op: 'add_activity' as const,
        dayNumber: 1,
        activity: { title: 'Gelato', type: 'food' as const, time: '17:00', durationMinutes: 30 },
      },
    ],
  };
  const setup = () => {
    const store = open();
    const id = store.getState().createTrip(sampleItinerary());
    return { store, id };
  };

  it('previews without storing anything, then accepts as one undo step', () => {
    const { store, id } = setup();
    const pid = store.getState().addProposal(id, addGelato, { messageId: 'm1' })!;
    expect(store.getState().addProposal(id, addGelato, { messageId: 'm1' })).toBe(pid);
    const before = tripIn(store, id);

    const preview = store.getState().previewProposal(id, pid)!;
    expect(preview.errors).toEqual([]);
    expect(preview.itinerary.days[0]!.activities.map((a) => a.title)).toContain('Gelato');
    expect(tripIn(store, id)).toBe(before);

    const result = store.getState().acceptProposal(id, pid)!;
    expect(result.applied).toBe(1);
    expect(result.itinerary.days).toEqual(preview.itinerary.days);
    expect(store.getState().proposalsFor(id)[0]).toMatchObject({ status: 'applied', messageId: 'm1' });
    expect(store.getState().lastUndoLabel(id)).toBe('Add a gelato stop');
    expect(store.getState().acceptProposal(id, pid)).toBeNull();

    store.getState().undo(id);
    expect(store.getState().proposalsFor(id)[0]?.status).toBe('pending');
    store.getState().redo(id);
    expect(store.getState().proposalsFor(id)[0]?.status).toBe('applied');
  });

  it('refuses a change whose target changed since it was proposed', () => {
    const { store, id } = setup();
    const pid = store.getState().addProposal(id, {
      id: 'change-2',
      summary: 'Drop the Uffizi',
      ops: [{ op: 'remove_activity', activityId: 'uffizi' }],
    })!;
    editTitle(store, id, 'uffizi', 'Uffizi (booked, do not touch)');

    expect(store.getState().previewProposal(id, pid)?.errors[0]?.message).toContain('changed');
    const result = store.getState().acceptProposal(id, pid)!;
    expect(result.applied).toBe(0);
    expect(stopIn(store, id, 'uffizi')).toBeDefined();
    expect(store.getState().proposalsFor(id)[0]).toMatchObject({ status: 'failed' });
    expect(store.getState().proposalsFor(id)[0]?.errors).toHaveLength(1);
  });

  it('applies the operations that still fit and reports the others', () => {
    const { store, id } = setup();
    const pid = store.getState().addProposal(id, {
      id: 'change-3',
      summary: 'Two changes',
      ops: [
        { op: 'remove_activity', activityId: 'lunch' },
        { op: 'remove_activity', activityId: 'gelato' },
      ],
    })!;
    store.getState().applyOps(id, [{ op: 'remove_activity', activityId: 'lunch' }], { source: 'user' });

    const result = store.getState().acceptProposal(id, pid)!;
    expect(result.applied).toBe(1);
    expect(result.errors.map((e) => e.index)).toEqual([0]);
    expect(store.getState().proposalsFor(id)[0]?.status).toBe('applied');
  });

  it('respects a lock added after the proposal', () => {
    const { store, id } = setup();
    const pid = store.getState().addProposal(id, {
      id: 'change-4',
      summary: 'Drop lunch',
      ops: [{ op: 'remove_activity', activityId: 'lunch' }],
    })!;
    store
      .getState()
      .applyOps(id, [{ op: 'update_activity', activityId: 'lunch', patch: { isLocked: true } }], {
        source: 'user',
      });
    expect(store.getState().acceptProposal(id, pid)?.applied).toBe(0);
    expect(store.getState().proposalsFor(id)[0]?.status).toBe('failed');
  });

  it('rejects', () => {
    const { store, id } = setup();
    const pid = store.getState().addProposal(id, addGelato)!;
    store.getState().rejectProposal(id, pid);
    expect(store.getState().proposalsFor(id)[0]?.status).toBe('rejected');
    expect(store.getState().acceptProposal(id, pid)).toBeNull();
    expect(store.getState().addProposal('missing', addGelato)).toBeNull();
    expect(store.getState().proposalsFor('missing')).toBe(store.getState().proposalsFor('other'));
  });

  it('does not grow without bound', () => {
    const { store, id } = setup();
    for (let i = 0; i < 80; i += 1) store.getState().addProposal(id, { ...addGelato, id: `c${i}` });
    expect(store.getState().proposalsFor(id)).toHaveLength(50);
  });
});

describe('ephemeral trips', () => {
  const setup = () => {
    const storage = createMemoryStorage();
    const store = open(storage);
    const id = store.getState().openEphemeralTrip(sampleItinerary(), { origin: 'shared' });
    return { storage, store, id };
  };

  it('is viewable like any trip but never saved or listed', () => {
    const { storage, store, id } = setup();
    expect(tripIn(store, id).destination).toBe('Florence');
    expect(store.getState().meta[id]).toMatchObject({ origin: 'shared', ephemeral: true });
    expect(listTrips(store.getState())).toEqual([]);
    expect(store.getState().order).toEqual([]);

    store.getState().touchOpened(id);
    store.getState().applyBackground(id, (it) => ({ ...it, verifiedAt: '2026-05-01T00:00:00Z' }));
    store.getState().createTrip(sampleItinerary({ id: 'mine' }));
    expect(storage.getItem(TRIPS_STORAGE_KEY)).not.toContain(id);
    expect(open(storage).getState().trips[id]).toBeUndefined();
  });

  it('refuses edits and has no history', () => {
    const { store, id } = setup();
    const before = tripIn(store, id);
    const result = editTitle(store, id, 'duomo', 'Hacked')!;
    expect(result).toMatchObject({ applied: 0, changedDayNumbers: [] });
    expect(result.errors).toEqual([{ index: 0, message: READ_ONLY_MESSAGE }]);
    expect(tripIn(store, id)).toBe(before);
    store.getState().replaceTrip(id, { ...before, title: 'Newer shared version' });
    expect(store.getState().canUndo(id)).toBe(false);
  });

  it('opens the same link once', () => {
    const { store, id } = setup();
    expect(store.getState().openEphemeralTrip(sampleItinerary())).toBe(id);
    const updated = sampleItinerary({ title: 'Updated by the owner' });
    expect(store.getState().openEphemeralTrip(updated)).toBe(id);
    expect(tripIn(store, id).title).toBe('Updated by the owner');
  });

  it('keeps only a few of them', () => {
    const { store } = setup();
    for (let i = 0; i < 12; i += 1) store.getState().openEphemeralTrip(sampleItinerary({ id: `s${i}` }));
    expect(Object.keys(store.getState().trips)).toHaveLength(5);
  });

  it('can be adopted as an ordinary copy', () => {
    const { storage, store, id } = setup();
    const mine = store.getState().adoptTrip(id)!;
    expect(mine).not.toBe(id);
    expect(store.getState().adoptTrip(id)).toBe(mine);
    expect(store.getState().meta[mine]).toMatchObject({ origin: 'local' });
    expect(store.getState().meta[mine]?.ephemeral).toBeUndefined();
    expect(editTitle(store, mine, 'duomo', 'Cathedral')?.applied).toBe(1);
    expect(stopIn(store, id, 'duomo').title).toBe('Duomo');
    expect(open(storage).getState().order).toEqual([mine]);
    expect(store.getState().adoptTrip(mine)).toBeNull();
  });
});

describe('budget and warnings', () => {
  it('computes the budget once per version of the trip', () => {
    reactAct(() => useTripsStore.getState().rehydrate());
    let id = '';
    reactAct(() => {
      id = useTripsStore.getState().createTrip(sampleItinerary());
    });
    const { result, rerender } = renderHook(() => useTripBudget(id));
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
    expect(first).toBeDefined();
  });

  it('combines engine and server warnings', () => {
    const itinerary = trip([], {
      days: [day([stop('a', '09:00'), stop('b', '09:15')])],
    });
    const server = [{ code: 'weather' as const, message: 'Rain expected', severity: 'info' as const }];
    const result = tripWarningsOf(itinerary, [...server, ...server]);
    expect(result.trip.filter((w) => w.code === 'weather')).toHaveLength(1);
    expect(result.score).toBeLessThan(100);
    expect(tripWarningsOf(undefined).count).toBe(0);
  });

  it('leaves out what was wrong with days that are over', () => {
    const late = { code: 'closed' as const, message: 'Closed.', severity: 'error' as const };
    const itinerary = sampleItinerary();
    itinerary.days[0]!.activities[0]!.warnings = [late];
    itinerary.days[1]!.activities[0]!.warnings = [late];
    const stopsNamed = (date: string) =>
      Object.keys(tripWarningsOf(itinerary, [], undefined, { date, time: '00:00' }).byActivity);
    expect(stopsNamed('2026-05-04')).toEqual(['duomo', 'boboli']);
    expect(stopsNamed('2026-05-05')).toEqual(['boboli']);
    expect(stopsNamed('2026-05-06')).toEqual([]);
  });

  it('says once by how much a plan is over its budget, and only while it is', () => {
    const stale = [
      { code: 'over_budget' as const, message: 'About €70, €20 over.', severity: 'warn' as const },
    ];
    const over = (totalBudget: number) =>
      tripWarningsOf({ ...sampleItinerary(), totalBudget }, stale).trip.filter(
        (w) => w.code === 'over_budget',
      );
    expect(over(10)).toHaveLength(1);
    expect(over(10)[0]?.message).toContain('over your €10 budget');
    expect(over(1000)).toEqual([]);
  });
});

describe('provider terms', () => {
  const google = () =>
    trip(
      [
        [
          stop('a', '09:00', {
            place: { provider: 'google', id: 'ChIJa', name: 'Secret name' },
            coordinates: { lat: 43.77, lng: 11.25 },
            leg: { ...leg(option('walk', 10, { source: 'google' })), preferredMode: 'walk' },
          }),
          stop('b', '11:00'),
        ],
      ],
      { verifiedAt: '2026-04-30T00:00:00Z' },
    );

  it('keeps only the chosen mode of a route that may not be stored', () => {
    const storage = createMemoryStorage();
    const id = open(storage).getState().createTrip(google());
    expect(stored(storage).trips[id]?.itinerary.days[0]?.activities[0]?.leg).toEqual({
      options: [],
      preferredMode: 'walk',
    });
  });

  it('removes expired coordinates from storage as soon as it loads, without waiting for an edit', () => {
    const storage = createMemoryStorage();
    const id = open(storage).getState().createTrip(google());
    expect(storage.getItem(TRIPS_STORAGE_KEY)).toContain('43.77');

    const later = createTripsStore({ storage, listen: false, now: () => new Date('2026-07-01T00:00:00Z') });
    expect(storage.getItem(TRIPS_STORAGE_KEY)).not.toContain('43.77');
    expect(stopIn(later, id, 'a').coordinates).toBeUndefined();
  });
});

describe('merging with the stored copy', () => {
  const setDuomo = (store: Store, id: string, closed: boolean, verifiedAt: string) =>
    store.getState().applyBackground(id, (it) => ({
      ...it,
      verifiedAt,
      days: it.days.map((d) => ({
        ...d,
        activities: d.activities.map((a) =>
          a.id === 'duomo'
            ? {
                ...a,
                warnings: closed
                  ? [{ code: 'closed' as const, message: 'Closed', severity: 'error' as const }]
                  : [],
              }
            : a,
        ),
      })),
    }));
  const isClosed = (store: Store, id: string) =>
    stopIn(store, id, 'duomo').warnings?.some((w) => w.code === 'closed') ?? false;

  it('does not bring back what a newer check in another tab cleared', () => {
    const storage = createMemoryStorage();
    const a = open(storage);
    const id = a.getState().createTrip(sampleItinerary());
    const b = open(storage);
    setDuomo(a, id, true, '2026-05-01T00:00:00Z');
    b.getState().syncFromStorage();
    expect(isClosed(b, id)).toBe(true);

    setDuomo(b, id, false, '2026-05-01T09:00:00Z');
    a.getState().syncFromStorage();
    expect(isClosed(a, id)).toBe(false);
  });

  it('keeps its provider content when the other tab only opened the trip', () => {
    const storage = createMemoryStorage();
    const a = open(storage);
    const id = a.getState().createTrip(
      trip([
        [
          stop('a', '09:00', {
            place: { provider: 'google', id: 'ChIJa', name: 'Secret name' },
            coordinates: { lat: 43.77, lng: 11.25 },
            leg: leg(option('walk', 10, { source: 'google' })),
          }),
          stop('b', '11:00'),
        ],
      ]),
    );
    const before = tripIn(a, id);
    const b = open(storage);
    b.getState().touchOpened(id);
    a.getState().syncFromStorage();
    expect(tripIn(a, id)).toEqual(before);
  });

  it('does not overwrite unreadable data until it could be backed up', () => {
    const storage = createMemoryStorage({ [TRIPS_STORAGE_KEY]: '{"trips":' });
    let full = true;
    const flaky: StorageLike = {
      getItem: (key) => storage.getItem(key),
      removeItem: (key) => storage.removeItem(key),
      setItem: (key, value) => {
        if (full) throw new DOMException('full', 'QuotaExceededError');
        storage.setItem(key, value);
      },
    };
    const store = open(flaky);
    store.getState().createTrip(sampleItinerary());
    expect(store.getState().persistError?.kind).toBe('quota');
    expect(storage.getItem(TRIPS_STORAGE_KEY)).toBe('{"trips":');

    full = false;
    editTitle(store, 'trip-florence', 'duomo', 'Cathedral');
    expect(storage.getItem(`${TRIPS_STORAGE_KEY}.corrupt`)).toBe('{"trips":');
    expect(open(storage).getState().order).toEqual(['trip-florence']);
    expect(store.getState().persistError).toBeNull();
  });
});

describe('must-do stops and undo labels', () => {
  const setup = () => {
    const store = open();
    const id = store.getState().createTrip(sampleItinerary());
    store
      .getState()
      .applyOps(id, [{ op: 'update_activity', activityId: 'lunch', patch: { isMandatory: true } }], {
        source: 'user',
      });
    return { store, id };
  };
  const ops = [
    { op: 'remove_activity' as const, activityId: 'lunch' },
    { op: 'update_activity' as const, activityId: 'duomo', patch: { title: 'Cathedral' } },
  ];

  it('labels a step with what was applied, not with what was refused', () => {
    const { store, id } = setup();
    const result = store.getState().applyOps(id, ops, { source: 'assistant' })!;
    expect(result.errors.map((e) => e.index)).toEqual([0]);
    expect(store.getState().lastUndoLabel(id)).toContain('Cathedral');
    expect(store.getState().lastUndoLabel(id)).not.toContain('Trattoria');
  });

  it('reports a refused removal per operation when accepting a proposal', () => {
    const { store, id } = setup();
    const pid = store.getState().addProposal(id, { id: 'c', summary: 'Drop lunch, rename', ops })!;
    const result = store.getState().acceptProposal(id, pid)!;
    expect(result.applied).toBe(1);
    expect(result.errors).toEqual([{ index: 0, message: expect.stringContaining('must-do') as string }]);
    expect(store.getState().lastUndoLabel(id)).not.toBe('Drop lunch, rename');
    expect(stopIn(store, id, 'lunch')).toBeDefined();
  });
});

describe('a trip deleted in another tab', () => {
  it('takes its proposals and server warnings with it', () => {
    const storage = createMemoryStorage();
    const a = open(storage);
    const id = a.getState().createTrip(sampleItinerary());
    a.getState().addProposal(id, {
      id: 'c',
      summary: 'Drop lunch',
      ops: [{ op: 'remove_activity', activityId: 'lunch' }],
    });
    a.getState().setServerWarnings(id, [{ code: 'weather', message: 'Hot', severity: 'info' }]);
    open(storage).getState().deleteTrip(id);
    a.getState().syncFromStorage();
    expect(a.getState().trips[id]).toBeUndefined();
    expect(a.getState().proposals).toEqual({});
    expect(a.getState().serverWarnings).toEqual({});
  });
});

describe('saved places', () => {
  const idea = { id: 'w1', content: 'Go to the market', type: 'text' as const };

  it('changes the wishlist as one undoable step and keeps server warnings', () => {
    const storage = createMemoryStorage();
    const store = open(storage);
    const id = store.getState().createTrip(sampleItinerary());
    store.getState().setServerWarnings(id, [{ code: 'weather', message: 'Rain likely.', severity: 'info' }]);

    expect(store.getState().setWishlist(id, (list) => [...list, idea], { label: 'Save 1 place' })).toBe(true);
    expect(tripIn(store, id).wishlist).toEqual([idea]);
    expect(stored(storage).trips[id]?.itinerary.wishlist).toEqual([idea]);
    expect(store.getState().serverWarnings[id]).toHaveLength(1);
    expect(store.getState().lastUndoLabel(id)).toBe('Save 1 place');

    store.getState().undo(id);
    expect(tripIn(store, id).wishlist).toEqual([]);
  });

  it('records nothing when nothing changes, and refuses missing or read-only trips', () => {
    const store = open();
    const id = store.getState().createTrip(sampleItinerary());
    expect(store.getState().setWishlist(id, (list) => [...list])).toBe(true);
    expect(store.getState().canUndo(id)).toBe(false);

    const shared = store.getState().openEphemeralTrip(sampleItinerary());
    expect(store.getState().setWishlist(shared, (list) => [...list, idea])).toBe(false);
    expect(store.getState().setWishlist('missing', (list) => [...list, idea])).toBe(false);
  });
});
