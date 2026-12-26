/**
 * What the traveler ticks off on the road: stops done and bookings made. It lives beside the trip,
 * not in it (the itinerary has no such fields), holds only our own ids and never provider content.
 */

import { useMemo } from 'react';
import { create } from 'zustand';
import { z } from 'zod';
import {
  browserStorage,
  parseJson,
  readItem,
  watchStorage,
  writeItem,
} from '../../lib/stores/persistence.ts';

export const TODAY_STORAGE_KEY = 'cicerone.today.v1';
/** Trips are remembered newest first; the rest are forgotten so storage cannot grow for ever. */
const MAX_TRIPS = 30;

const IdsSchema = z.array(z.string()).catch([]);
const MarksSchema = z.object({
  done: IdsSchema,
  booked: IdsSchema,
  /** Of those, the ones that nothing had locked before the tick did. */
  lockedByTick: IdsSchema,
  updatedAt: z.number().catch(0),
});
export type TripMarks = z.infer<typeof MarksSchema>;

const StoredSchema = z.object({ trips: z.record(z.string(), z.unknown()).catch({}) });

function read(): Record<string, TripMarks> {
  const storage = browserStorage();
  const raw = storage ? readItem(storage, TODAY_STORAGE_KEY) : null;
  const stored = StoredSchema.safeParse(raw ? parseJson(raw) : {});
  if (!stored.success) return {};
  // One damaged trip must not cost the others their marks.
  return Object.fromEntries(
    Object.entries(stored.data.trips).flatMap(([id, value]) => {
      const marks = MarksSchema.safeParse(value);
      return marks.success ? [[id, marks.data] as const] : [];
    }),
  );
}

interface TodayState {
  trips: Record<string, TripMarks>;
  /** The last change could not be written to the device. */
  unsaved: boolean;
  setDone: (tripId: string, activityId: string, done: boolean) => void;
  setBooked: (tripId: string, activityId: string, booked: boolean, lockedByTick: boolean) => void;
  /** Drops the ticks of trips that no longer exist. */
  forget: (tripIds: readonly string[]) => void;
}

const toggled = (ids: string[], id: string, on: boolean): string[] =>
  on ? (ids.includes(id) ? ids : [...ids, id]) : ids.filter((other) => other !== id);

export const useTodayStore = create<TodayState>()((set, get) => {
  const change = (tripId: string, edit: (marks: TripMarks) => TripMarks) => {
    // Another tab may have written since: start from what is stored, unless the last write failed
    // and what is stored is therefore older than what is here.
    const trips = get().unsaved ? { ...get().trips } : { ...get().trips, ...read() };
    const current = Object.hasOwn(trips, tripId) ? trips[tripId]! : MarksSchema.parse({});
    trips[tripId] = { ...edit(current), updatedAt: Date.now() };
    const kept = Object.fromEntries(
      Object.entries(trips)
        .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_TRIPS),
    );
    const storage = browserStorage();
    const error = storage
      ? writeItem(storage, TODAY_STORAGE_KEY, JSON.stringify({ trips: kept }))
      : 'unavailable';
    set({ trips: kept, unsaved: error !== null });
  };

  return {
    trips: read(),
    unsaved: false,
    setDone: (tripId, activityId, done) =>
      change(tripId, (marks) => ({ ...marks, done: toggled(marks.done, activityId, done) })),
    setBooked: (tripId, activityId, booked, lockedByTick) =>
      change(tripId, (marks) => ({
        ...marks,
        booked: toggled(marks.booked, activityId, booked),
        lockedByTick: toggled(marks.lockedByTick, activityId, lockedByTick),
      })),
    forget: (tripIds) => {
      const trips = get().unsaved ? { ...get().trips } : { ...get().trips, ...read() };
      const found = tripIds.filter((id) => Object.hasOwn(trips, id));
      if (found.length === 0) return;
      for (const id of found) delete trips[id];
      const storage = browserStorage();
      const error = storage
        ? writeItem(storage, TODAY_STORAGE_KEY, JSON.stringify({ trips }))
        : 'unavailable';
      set({ trips, unsaved: error !== null });
    },
  };
});

watchStorage([TODAY_STORAGE_KEY], () => useTodayStore.setState({ trips: read() }));

const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];

/** For "delete everything": forgets what was ticked off and booked. Returns the way back. */
export function clearTodayData(): () => void {
  const removed = { ...useTodayStore.getState().trips, ...read() };
  try {
    browserStorage()?.removeItem(TODAY_STORAGE_KEY);
  } catch {
    // nothing can be stored here, so nothing is left behind
  }
  useTodayStore.setState({ trips: {}, unsaved: false });
  return () => {
    const trips = read();
    for (const [id, marks] of Object.entries(removed)) {
      const since = Object.hasOwn(trips, id) ? trips[id]! : undefined;
      trips[id] = since
        ? {
            done: union(marks.done, since.done),
            booked: union(marks.booked, since.booked),
            lockedByTick: union(marks.lockedByTick, since.lockedByTick),
            updatedAt: Math.max(marks.updatedAt, since.updatedAt),
          }
        : marks;
    }
    const storage = browserStorage();
    const error = storage ? writeItem(storage, TODAY_STORAGE_KEY, JSON.stringify({ trips })) : 'unavailable';
    useTodayStore.setState({ trips, unsaved: error !== null });
  };
}

/** For tests. */
export function resetTodayStore(): void {
  useTodayStore.setState({ trips: read(), unsaved: false });
}

const NONE: string[] = [];

export function useDoneIds(tripId: string): ReadonlySet<string> {
  const done = useTodayStore((s) => (Object.hasOwn(s.trips, tripId) ? s.trips[tripId]!.done : NONE));
  return useMemo(() => new Set(done), [done]);
}

export function useBookedIds(tripId: string): ReadonlySet<string> {
  const booked = useTodayStore((s) => (Object.hasOwn(s.trips, tripId) ? s.trips[tripId]!.booked : NONE));
  return useMemo(() => new Set(booked), [booked]);
}
