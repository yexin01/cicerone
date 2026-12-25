/**
 * Completes a stored trip when it is opened: places are verified again (stored trips carry no
 * provider content), then travel legs are filled in. All of it is background data, so it creates no
 * undo step, and the trip stays usable while it runs or when it fails.
 */

import { useCallback, useEffect } from 'react';
import { create } from 'zustand';
import type { ActivityCheck } from '../../../shared/api.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { isGooglePlace, needsRehydration } from '../../../shared/storage.ts';
import { verifyTrip } from '../api/endpoints.ts';
import { toApiError } from '../api/errors.ts';
import type { ApiError } from '../api/errors.ts';
import { getProfileForRequest } from '../stores/profile.ts';
import { useTripsStore } from '../stores/trips.ts';
import { effectivePreferences, itineraryForRequest, revalidate } from './itinerary.ts';
import { scheduleLegSync } from './legSync.ts';
import { createRetainer } from './retainer.ts';
import { applyChecks, verifiedInputs } from './viewData.ts';

export type HydrationStatus = 'idle' | 'checking' | 'done' | 'error';

/** What verification found about one stop, beyond what is stored on the activity. */
export type ActivityCheckDetails = Pick<ActivityCheck, 'openAtScheduledTime' | 'hoursForDay'>;

export interface HydrationState {
  status: HydrationStatus;
  error: ApiError | null;
  checkedAt: string | null;
  checks: Record<string, ActivityCheckDetails>;
}

const IDLE: HydrationState = { status: 'idle', error: null, checkedAt: null, checks: {} };

export const useHydrationStore = create<{ byTrip: Record<string, HydrationState> }>()(() => ({
  byTrip: {},
}));

interface Run {
  controller: AbortController;
  promise: Promise<void>;
}

const runs = new Map<string, Run>();

const tripOf = (tripId: string): Itinerary | undefined => {
  const { trips } = useTripsStore.getState();
  return Object.hasOwn(trips, tripId) ? trips[tripId] : undefined;
};

const setState = (tripId: string, patch: Partial<HydrationState>) =>
  useHydrationStore.setState((s) => ({
    byTrip: { ...s.byTrip, [tripId]: { ...(s.byTrip[tripId] ?? IDLE), ...patch } },
  }));

async function run(tripId: string, itinerary: Itinerary, signal: AbortSignal): Promise<void> {
  const inputs = verifiedInputs(itinerary);
  const response = await verifyTrip({ itinerary: itineraryForRequest(itinerary) }, { signal });
  if (signal.aborted) return;
  const { applyBackground, setServerWarnings } = useTripsStore.getState();
  applyBackground(tripId, (trip, context) => {
    const next = applyChecks(trip, inputs, response);
    if (next === trip || !context.current) return next;
    return revalidate(next, effectivePreferences(next, getProfileForRequest().preferences));
  });
  setServerWarnings(tripId, response.tripWarnings);
  setState(tripId, {
    status: 'done',
    error: null,
    checkedAt: response.checkedAt,
    checks: Object.fromEntries(
      response.checks.map((c) => [
        c.activityId,
        {
          ...(c.openAtScheduledTime === undefined ? {} : { openAtScheduledTime: c.openAtScheduledTime }),
          ...(c.hoursForDay === undefined ? {} : { hoursForDay: c.hoursForDay }),
        },
      ]),
    ),
  });
}

export interface HydrateOptions {
  /** Verify even if nothing seems to be missing ("Re-check now"). */
  force?: boolean;
}

/** Never rejects; failures are reported in `useHydrationStore`. */
export function hydrateTrip(tripId: string, options: HydrateOptions = {}): Promise<void> {
  const running = runs.get(tripId);
  if (running) return running.promise;
  const itinerary = tripOf(tripId);
  if (!itinerary || itinerary.days.every((d) => d.activities.length === 0)) return Promise.resolve();

  const needs = needsRehydration(itinerary, new Date().toISOString());
  // `needs.coordinates` also covers the accommodation, which a verify call cannot restore.
  const coordinates =
    needs.coordinates &&
    itinerary.days.some((d) => d.activities.some((a) => isGooglePlace(a.place) && !a.coordinates));
  if (!options.force && !coordinates && !needs.verification) {
    scheduleLegSync(tripId, 0);
    return Promise.resolve();
  }

  const controller = new AbortController();
  const entry: Run = { controller, promise: Promise.resolve() };
  runs.set(tripId, entry);
  setState(tripId, { status: 'checking', error: null });
  entry.promise = run(tripId, itinerary, controller.signal)
    .catch((cause: unknown) => {
      if (!controller.signal.aborted) setState(tripId, { status: 'error', error: toApiError(cause) });
    })
    .finally(() => {
      if (runs.get(tripId) !== entry) return;
      runs.delete(tripId);
      // Also after a failure: what is located already can still be routed.
      scheduleLegSync(tripId, 0);
    });
  return entry.promise;
}

export function cancelHydration(tripId: string): void {
  const running = runs.get(tripId);
  if (!running) return;
  running.controller.abort();
  runs.delete(tripId);
  setState(tripId, { status: 'idle' });
}

/** For tests and sign-out. */
export function resetHydration(): void {
  for (const id of [...runs.keys()]) cancelHydration(id);
  useHydrationStore.setState({ byTrip: {} });
}

const retain = createRetainer(cancelHydration);

export interface TripHydration extends HydrationState {
  recheck: () => Promise<void>;
}

/** Mount once in the trip workspace: completes the trip once per opening. */
export function useTripHydration(tripId: string | null | undefined): TripHydration {
  const exists = useTripsStore((s) => Boolean(tripId && Object.hasOwn(s.trips, tripId)));
  const state = useHydrationStore((s) => (tripId ? s.byTrip[tripId] : undefined)) ?? IDLE;

  useEffect(() => {
    if (!tripId || !exists) return undefined;
    const release = retain(tripId);
    void hydrateTrip(tripId);
    return release;
  }, [tripId, exists]);

  const recheck = useCallback(
    () => (tripId ? hydrateTrip(tripId, { force: true }) : Promise.resolve()),
    [tripId],
  );
  return { ...state, recheck };
}

/** Verification details of one stop, from this session. */
export function useActivityCheck(
  tripId: string | null | undefined,
  activityId: string,
): ActivityCheckDetails | undefined {
  return useHydrationStore((s) => (tripId ? s.byTrip[tripId]?.checks[activityId] : undefined));
}
