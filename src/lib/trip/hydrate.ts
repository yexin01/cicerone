/**
 * Completes a stored trip when it is opened: places are verified again (stored trips carry no
 * provider content), then travel legs are filled in. All of it is background data, so it creates no
 * undo step, and the trip stays usable while it runs or when it fails.
 */

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { create } from 'zustand';
import type { ActivityCheck } from '../../../shared/api.ts';
import type { Activity, Itinerary } from '../../../shared/schemas.ts';
import { needsRehydration } from '../../../shared/storage.ts';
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

/** The visit a check was asked about, with the place it was matched to. */
export interface CheckSubject {
  date: string;
  time: string;
  durationMinutes: number;
  title: string;
  location: string;
  placeId: string | undefined;
}

export interface HydrationState {
  status: HydrationStatus;
  error: ApiError | null;
  checkedAt: string | null;
  checks: Record<string, ActivityCheckDetails>;
  /** By activity id, like `checks`. */
  subjects: Record<string, CheckSubject>;
}

const IDLE: HydrationState = { status: 'idle', error: null, checkedAt: null, checks: {}, subjects: {} };

/** Still that place on that day: a swapped or moved stop keeps its id, not its hours. */
function samePlaceAndDay(subject: CheckSubject, date: string, activity: Activity): boolean {
  if (subject.date !== date) return false;
  const placeId = activity.place?.id;
  return subject.placeId || placeId
    ? subject.placeId === placeId
    : subject.title === activity.title && subject.location === activity.location;
}

/** Whether "open at your planned time" still answers for this stop. */
export function sameVisit(subject: CheckSubject, date: string, activity: Activity): boolean {
  return (
    samePlaceAndDay(subject, date, activity) &&
    subject.time === activity.time &&
    subject.durationMinutes === activity.durationMinutes
  );
}

function subjectsOf(
  sent: Itinerary,
  response: Awaited<ReturnType<typeof verifyTrip>>,
): Record<string, CheckSubject> {
  const found = new Map(response.checks.map((c) => [c.activityId, c.place?.id]));
  return Object.fromEntries(
    sent.days.flatMap((day) =>
      day.activities.flatMap((a) =>
        found.has(a.id)
          ? [
              [
                a.id,
                {
                  date: day.date,
                  time: a.time,
                  durationMinutes: a.durationMinutes,
                  title: a.title,
                  location: a.location,
                  placeId: found.get(a.id) ?? a.place?.id,
                },
              ],
            ]
          : [],
      ),
    ),
  );
}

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
  const stayPlaceId = itinerary.logistics.accommodation.place?.id;
  const response = await verifyTrip({ itinerary: itineraryForRequest(itinerary) }, { signal });
  if (signal.aborted) return;
  const { applyBackground, setServerWarnings } = useTripsStore.getState();
  applyBackground(tripId, (trip, context) => {
    const next = applyChecks(trip, inputs, response, stayPlaceId);
    if (next === trip || !context.current) return next;
    return revalidate(next, effectivePreferences(next, getProfileForRequest().preferences));
  });
  setServerWarnings(tripId, response.tripWarnings);
  setState(tripId, {
    status: 'done',
    error: null,
    checkedAt: response.checkedAt,
    subjects: subjectsOf(itinerary, response),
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
  if (!options.force && !needs.coordinates && !needs.verification) {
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

/** On other dates other opening hours apply, so what the last check said is worth nothing. */
function recheckForNewDates(tripId: string): void {
  const itinerary = tripOf(tripId);
  // A trip that is over is not verified, whenever that was last done.
  const undated = itinerary && { ...itinerary, verifiedAt: undefined };
  if (!undated || !needsRehydration(undated, new Date().toISOString()).verification) return;
  cancelHydration(tripId);
  void hydrateTrip(tripId, { force: true });
}

/** Mount once in the trip workspace: completes the trip once per opening, and again on new dates. */
export function useTripHydration(tripId: string | null | undefined): TripHydration {
  const exists = useTripsStore((s) => Boolean(tripId && Object.hasOwn(s.trips, tripId)));
  const firstDate = useTripsStore((s) => (tripId ? s.trips[tripId]?.days[0]?.date : undefined));
  const state = useHydrationStore((s) => (tripId ? s.byTrip[tripId] : undefined)) ?? IDLE;
  const dated = useRef({ tripId, firstDate });

  useEffect(() => {
    if (!tripId || !exists) return undefined;
    const release = retain(tripId);
    void hydrateTrip(tripId);
    return release;
  }, [tripId, exists]);

  useEffect(() => {
    const before = dated.current;
    dated.current = { tripId, firstDate };
    if (!tripId || before.tripId !== tripId || !before.firstDate || !firstDate) return;
    if (before.firstDate !== firstDate) recheckForNewDates(tripId);
  }, [tripId, firstDate]);

  const recheck = useCallback(
    () => (tripId ? hydrateTrip(tripId, { force: true }) : Promise.resolve()),
    [tripId],
  );
  return { ...state, recheck };
}

/**
 * Verification details of one stop, from this session, as far as they still hold: none once the
 * stop is another place or on another day, and only the day's hours once it is at another time.
 */
export function useActivityCheck(
  tripId: string | null | undefined,
  activityId: string,
): ActivityCheckDetails | undefined {
  const check = useHydrationStore((s) => (tripId ? s.byTrip[tripId]?.checks[activityId] : undefined));
  const subject = useHydrationStore((s) => (tripId ? s.byTrip[tripId]?.subjects[activityId] : undefined));
  const trip = useTripsStore((s) => (tripId ? s.trips[tripId] : undefined));
  return useMemo(() => {
    const day = trip?.days.find((d) => d.activities.some((a) => a.id === activityId));
    const activity = day?.activities.find((a) => a.id === activityId);
    if (!check || !subject || !day || !activity) return undefined;
    if (sameVisit(subject, day.date, activity)) return check;
    return samePlaceAndDay(subject, day.date, activity) && check.hoursForDay !== undefined
      ? { hoursForDay: check.hoursForDay }
      : undefined;
  }, [check, subject, trip, activityId]);
}
