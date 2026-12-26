/**
 * Keeps travel legs filled in: finds consecutive located stops without travel data, asks the routing
 * API one day at a time and stores the answers as background data (no undo step).
 */

import { useCallback, useEffect } from 'react';
import { create } from 'zustand';
import { timelineStarts } from '../../../shared/engine/schedule.ts';
import { addDays, formatTime, isValidDate, MINUTES_PER_DAY } from '../../../shared/engine/time.ts';
import type { TravelMode, TravelPreferences, Itinerary } from '../../../shared/schemas.ts';
import { getLegs } from '../api/endpoints.ts';
import { toApiError } from '../api/errors.ts';
import type { ApiError } from '../api/errors.ts';
import { useOnlineStatus } from '../hooks/useOnlineStatus.ts';
import { getProfileForRequest } from '../stores/profile.ts';
import { useTripsStore } from '../stores/trips.ts';
import { effectivePreferences, hopsOf, needsLeg, revalidate, waypointOf } from './itinerary.ts';
import type { Hop } from './itinerary.ts';
import { createRetainer } from './retainer.ts';
import { applyLegFacts } from './viewData.ts';
import type { LegFact } from './viewData.ts';

export type LegSyncStatus = 'idle' | 'syncing' | 'error';

export interface LegSyncState {
  status: LegSyncStatus;
  error: ApiError | null;
  /** Routing provider of the last successful request, and the credit it asks to be shown. */
  provider: string | null;
  attribution: string | null;
  syncedAt: string | null;
}

const IDLE: LegSyncState = { status: 'idle', error: null, provider: null, attribution: null, syncedAt: null };

export const useLegSyncStore = create<{ byTrip: Record<string, LegSyncState> }>()(() => ({ byTrip: {} }));

export const LEG_SYNC_DEBOUNCE_MS = 600;
const BATCH_LIMIT = 40;
const MAX_UNROUTABLE = 500;
const DEFAULT_MODES: TravelMode[] = ['walk', 'transit', 'drive'];

interface Run {
  controller: AbortController;
  /** Journeys this run is asking about. */
  keys: Set<string>;
  dayNumbers: number[] | undefined;
  promise: Promise<void>;
}

const runs = new Map<string, Run>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** Journeys the router had no answer for, so they are not asked about again and again. */
const unroutable = new Map<string, Set<string>>();
/** Journeys of a failed request. They wait for a retry, not for the next unrelated change. */
const failed = new Map<string, Set<string>>();
/** Trips on a page that promises to move nothing by itself. */
const keepingTimes = new Set<string>();

const tripOf = (tripId: string): Itinerary | undefined => {
  const { trips } = useTripsStore.getState();
  return Object.hasOwn(trips, tripId) ? trips[tripId] : undefined;
};

const setState = (tripId: string, patch: Partial<LegSyncState>) =>
  useLegSyncStore.setState((s) => ({
    byTrip: { ...s.byTrip, [tripId]: { ...(s.byTrip[tripId] ?? IDLE), ...patch } },
  }));

const revisionOf = (tripId: string) => useTripsStore.getState().versions[tripId]?.rev;

const preferencesFor = (itinerary: Itinerary): TravelPreferences =>
  effectivePreferences(itinerary, getProfileForRequest().preferences);

function missingHops(tripId: string, itinerary: Itinerary, dayNumbers?: number[], force?: boolean): Hop[] {
  const skip = unroutable.get(tripId);
  return hopsOf(itinerary, dayNumbers).filter((h) => force || (needsLeg(h.from) && !skip?.has(h.key)));
}

/** Changes exactly when a journey appears that still has to be looked up. */
export function missingLegSignature(tripId: string, itinerary: Itinerary | undefined): string {
  return itinerary
    ? missingHops(tripId, itinerary)
        .map((h) => h.key)
        .join(' ')
    : '';
}

function modesFor(preferences: TravelPreferences): TravelMode[] {
  const wanted = preferences.transportModes?.length ? preferences.transportModes : DEFAULT_MODES;
  // Walking is always worth knowing about for short hops.
  return [...new Set<TravelMode>([...wanted, 'walk'])].slice(0, 4);
}

/** When a journey starts. The small hours that close an evening belong to the next date. */
function departureOf(itinerary: Itinerary, hop: Hop): { date: string; departureTime?: string } {
  const activities = itinerary.days.find((day) => day.dayNumber === hop.dayNumber)?.activities ?? [];
  const start = timelineStarts(activities)[activities.indexOf(hop.from)];
  if (start === null || start === undefined) return { date: hop.date };
  const leaves = start + hop.from.durationMinutes;
  return leaves < MINUTES_PER_DAY || !isValidDate(hop.date)
    ? { date: hop.date, departureTime: formatTime(leaves) }
    : { date: addDays(hop.date, 1), departureTime: formatTime(leaves - MINUTES_PER_DAY) };
}

function requestFor(itinerary: Itinerary, hops: Hop[]) {
  const preferences = preferencesFor(itinerary);
  return {
    legs: hops.map((hop) => {
      const { departureTime } = departureOf(itinerary, hop);
      return {
        id: hop.from.id,
        origin: waypointOf(hop.from)!,
        destination: waypointOf(hop.to)!,
        ...(departureTime ? { departureTime } : {}),
      };
    }),
    modes: modesFor(preferences),
    date: departureOf(itinerary, hops[0]!).date,
    currency: itinerary.currency,
    travelers: itinerary.travelers ?? 1,
    ...(itinerary.timeZone ? { timeZone: itinerary.timeZone } : {}),
    ...(preferences.language ? { lang: preferences.language } : {}),
  };
}

/** One request per day and date, split when a day exceeds what the API accepts. */
function batches(itinerary: Itinerary, hops: Hop[]): Hop[][] {
  const byDay = new Map<string, Hop[]>();
  for (const hop of hops) {
    const key = `${hop.dayNumber} ${departureOf(itinerary, hop).date}`;
    byDay.set(key, [...(byDay.get(key) ?? []), hop]);
  }
  return [...byDay.values()].flatMap((day) =>
    Array.from({ length: Math.ceil(day.length / BATCH_LIMIT) }, (_, i) =>
      day.slice(i * BATCH_LIMIT, (i + 1) * BATCH_LIMIT),
    ),
  );
}

function apply(tripId: string, facts: Map<string, LegFact>, dayNumbers: number[], force: boolean): void {
  if (facts.size === 0) return;
  const { editedDays, applyBackground } = useTripsStore.getState();
  const edited = (Object.hasOwn(editedDays, tripId) ? editedDays[tripId]! : []).filter((d) =>
    dayNumbers.includes(d),
  );
  applyBackground(tripId, (itinerary, context) => {
    const preferences = preferencesFor(itinerary);
    const next = applyLegFacts(itinerary, facts, {
      preferences,
      choices: context.hints.modes,
      pinned: context.hints.pinned,
      force,
      keepTimes: keepingTimes.has(tripId),
      ...(context.current ? { editedDays: edited } : {}),
    });
    // Snapshots are revalidated when they are restored.
    return next === itinerary || !context.current ? next : revalidate(next, preferences);
  });
}

async function run(
  tripId: string,
  itinerary: Itinerary,
  hops: Hop[],
  force: boolean,
  signal: AbortSignal,
): Promise<void> {
  let provider: string | null = null;
  let attribution: string | null = null;
  const queue = batches(itinerary, hops);
  const revision = revisionOf(tripId);

  for (const [index, batch] of queue.entries()) {
    try {
      const response = await getLegs(requestFor(itinerary, batch), { signal });
      if (signal.aborted) return;
      provider = response.provider;
      attribution = response.attribution ?? null;
      const computedAt = new Date().toISOString();
      const answers = new Map(response.legs.map((leg) => [leg.id, leg.options]));
      const facts = new Map<string, LegFact>();
      for (const hop of batch) {
        const options = answers.get(hop.from.id) ?? [];
        if (options.every((o) => o.source === 'llm')) {
          const skip = unroutable.get(tripId) ?? new Set<string>();
          unroutable.set(tripId, skip.add(hop.key));
          if (skip.size > MAX_UNROUTABLE) skip.delete(skip.values().next().value!);
        } else {
          facts.set(hop.key, { options, computedAt });
        }
      }
      // Stored at once: what has arrived survives a later failure or a newer edit.
      apply(tripId, facts, [batch[0]!.dayNumber], force);
    } catch (cause) {
      if (signal.aborted) return;
      failed.set(tripId, new Set(queue.slice(index).flatMap((b) => b.map((h) => h.key))));
      setState(tripId, { status: 'error', error: toApiError(cause) });
      return;
    }
  }

  failed.delete(tripId);
  // A day edited while this ran still has to be rescheduled, by the next run.
  if (revisionOf(tripId) === revision) {
    useTripsStore.getState().clearEditedDays(tripId, [...new Set(hops.map((h) => h.dayNumber))]);
  }
  setState(tripId, {
    status: 'idle',
    error: null,
    provider,
    attribution,
    syncedAt: new Date().toISOString(),
  });
}

function stop(tripId: string): void {
  clearTimeout(timers.get(tripId));
  timers.delete(tripId);
}

export interface SyncLegsOptions {
  dayNumbers?: number[];
  /** Recompute journeys that already have travel data, and retry unroutable ones. */
  force?: boolean;
}

/** Resolves when the lookup is over; failures are reported in `useLegSyncStore`, never thrown. */
export function syncLegs(tripId: string, options: SyncLegsOptions = {}): Promise<void> {
  const force = options.force ?? false;
  let { dayNumbers } = options;
  if (!dayNumbers) stop(tripId);
  if (force) unroutable.delete(tripId);
  useTripsStore.getState().syncFromStorage();
  const itinerary = tripOf(tripId);
  if (!itinerary) return Promise.resolve();

  const running = runs.get(tripId);
  if (running) {
    const needed = missingHops(tripId, itinerary, dayNumbers, force);
    if (!force && needed.every((h) => running.keys.has(h.key))) return running.promise;
    running.controller.abort();
    runs.delete(tripId);
    // The replacement covers what the aborted run was asked to do.
    dayNumbers =
      dayNumbers && running.dayNumbers ? [...new Set([...dayNumbers, ...running.dayNumbers])] : undefined;
  }

  const hops = missingHops(tripId, itinerary, dayNumbers, force);
  if (hops.length === 0) {
    const days = dayNumbers ?? itinerary.days.map((d) => d.dayNumber);
    useTripsStore.getState().clearEditedDays(tripId, days);
    if (useLegSyncStore.getState().byTrip[tripId]) setState(tripId, { status: 'idle', error: null });
    return Promise.resolve();
  }

  const controller = new AbortController();
  const entry: Run = {
    controller,
    keys: new Set(hops.map((h) => h.key)),
    dayNumbers,
    promise: Promise.resolve(),
  };
  runs.set(tripId, entry);
  setState(tripId, { status: 'syncing', error: null });
  entry.promise = run(tripId, itinerary, hops, force, controller.signal)
    .catch((cause: unknown) => {
      // A bug must show up as a failed sync, not as an unhandled rejection.
      setState(tripId, { status: 'error', error: toApiError(cause) });
    })
    .finally(() => {
      if (runs.get(tripId) === entry) runs.delete(tripId);
    });
  return entry.promise;
}

/** Debounced `syncLegs`, for reacting to edits. */
export function scheduleLegSync(tripId: string, delayMs = LEG_SYNC_DEBOUNCE_MS): void {
  stop(tripId);
  timers.set(
    tripId,
    setTimeout(() => {
      timers.delete(tripId);
      void syncLegs(tripId);
    }, delayMs),
  );
}

export function cancelLegSync(tripId: string): void {
  stop(tripId);
  const running = runs.get(tripId);
  if (!running) return;
  running.controller.abort();
  runs.delete(tripId);
  setState(tripId, { status: 'idle' });
}

/** For tests and sign-out. */
export function resetLegSync(): void {
  for (const id of [...timers.keys(), ...runs.keys()]) cancelLegSync(id);
  unroutable.clear();
  failed.clear();
  useLegSyncStore.setState({ byTrip: {} });
}

const retain = createRetainer(cancelLegSync);

export interface LegSync extends LegSyncState {
  /** Asks again, including journeys that had no answer. */
  retry: () => Promise<void>;
}

/**
 * Mount once in the trip workspace: syncs on open and after every edit that creates a new journey.
 * After a failure it waits for the next such edit, the connection coming back, or `retry`.
 * With `keepTimes` the journeys are only filled in: no stop gets another time because of them.
 */
export function useLegSync(
  tripId: string | null | undefined,
  { keepTimes = false }: { keepTimes?: boolean } = {},
): LegSync {
  const signature = useTripsStore((s) =>
    tripId && Object.hasOwn(s.trips, tripId) ? missingLegSignature(tripId, s.trips[tripId]) : '',
  );
  const online = useOnlineStatus();
  const state = useLegSyncStore((s) => (tripId ? s.byTrip[tripId] : undefined)) ?? IDLE;

  useEffect(() => (tripId ? retain(tripId) : undefined), [tripId]);
  useEffect(() => {
    if (!tripId || !keepTimes) return;
    keepingTimes.add(tripId);
    return () => void keepingTimes.delete(tripId);
  }, [tripId, keepTimes]);
  useEffect(() => {
    if (!tripId) return;
    // Coming back online is a reason to try failed journeys again.
    if (!online) {
      failed.delete(tripId);
      return;
    }
    const itinerary = tripOf(tripId);
    if (!signature || !itinerary) return;
    const given = failed.get(tripId);
    if (!missingHops(tripId, itinerary).every((h) => given?.has(h.key))) scheduleLegSync(tripId);
  }, [tripId, signature, online]);

  const retry = useCallback(() => {
    if (!tripId) return Promise.resolve();
    failed.delete(tripId);
    unroutable.delete(tripId);
    return syncLegs(tripId);
  }, [tripId]);

  return { ...state, retry };
}
