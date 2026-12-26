/** One browser for sync tests: its own storage and stores, sharing a fake cloud. */

import { createMemoryStorage } from '../../../lib/stores/persistence.ts';
import type { StorageLike } from '../../../lib/stores/persistence.ts';
import { createProfileStore } from '../../../lib/stores/profile.ts';
import { createTripsStore, listTrips } from '../../../lib/stores/trips.ts';
import { watchDeletions } from '../sync/deletions.ts';
import { pendingChanges, syncOnce } from '../sync/engine.ts';
import type { SyncReport } from '../sync/engine.ts';
import { createSyncStateStore } from '../sync/state.ts';
import type { FakeCloud } from './fakeCloud.ts';

/** A clock all devices share, moving a second with every reading. */
export function createClock(start = '2026-03-01T09:00:00.000Z') {
  let time = Date.parse(start);
  const now = () => new Date((time += 1000));
  return Object.assign(now, { advance: (ms: number) => void (time += ms) });
}
export type Clock = ReturnType<typeof createClock>;

/** Storage with one allowance for everything in it, like a browser's. It starts out unlimited. */
export function createLimitedStorage() {
  const items = new Map<string, string>();
  const size = () => [...items].reduce((sum, [key, value]) => sum + key.length + value.length, 0);
  let limit = Infinity;
  return {
    getItem: (key: string) => items.get(key) ?? null,
    removeItem: (key: string) => void items.delete(key),
    setItem(key: string, value: string) {
      if (size() - (items.get(key)?.length ?? -key.length) + value.length > limit) {
        throw new DOMException('full', 'QuotaExceededError');
      }
      items.set(key, value);
    },
    /** From now on there is room for this many characters more. */
    leave: (room: number) => void (limit = size() + room),
  };
}

export function createDevice(
  cloud: FakeCloud,
  clock: Clock,
  options: { userId?: string; signedIn?: boolean; storage?: StorageLike } = {},
) {
  const storage = options.storage ?? createMemoryStorage();
  const trips = createTripsStore({ storage, listen: false, now: clock });
  const profile = createProfileStore({ storage, listen: false, now: clock });
  const state = createSyncStateStore(storage, [trips, profile]);
  const stopWatching = watchDeletions(trips, state, clock);
  let userId = options.userId ?? 'user-a';
  if (options.signedIn ?? true) state.setActive(userId);

  const pass = (undoWindowMs = 0, retryRefused = false) =>
    syncOnce({
      userId,
      remote: cloud.forUser(userId),
      trips,
      profile,
      state,
      now: clock,
      undoWindowMs,
      retryRefused,
    });

  return {
    storage,
    trips,
    profile,
    state,
    stopWatching,
    pass,
    /** Passes until nothing more is asked for, like the controller does. */
    async sync({ retryRefused = false } = {}): Promise<SyncReport> {
      const total = await pass(0, retryRefused);
      for (let i = 0; i < 3 && total.again; i++) {
        const next = await pass();
        const { again, failure, rejected, refusal } = next;
        Object.assign(total, { again, failure, rejected, refusal });
        total.uploaded += next.uploaded;
        total.added.push(...next.added);
        total.returned.push(...next.returned);
        total.updated.push(...next.updated);
        total.removed.push(...next.removed);
        total.conflicts.push(...next.conflicts);
      }
      return total;
    },
    signIn(next = userId) {
      userId = next;
      state.setActive(userId);
    },
    signOut: () => state.setActive(null),
    pending: () => pendingChanges({ trips, profile, state, userId }),
    titles: () => listTrips(trips.getState()).map((e) => e.trip.title),
    saved: () => listTrips(trips.getState()),
    trip: (id: string) => trips.getState().trips[id]!,
    rename(id: string, title: string) {
      trips.getState().replaceTrip(id, { ...trips.getState().trips[id]!, title });
    },
  };
}
export type Device = ReturnType<typeof createDevice>;
