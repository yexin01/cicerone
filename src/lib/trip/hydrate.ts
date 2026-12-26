/**
 * Completes a stored trip when it is opened: places are verified again (stored trips carry no
 * provider content), then travel legs are filled in. An edit that gives a stop another day, time,
 * length or place drops what was said about its opening hours, so those stops are then asked about
 * again, and a stay that was typed in is looked for on the map. All of it is background data, so it
 * creates no undo step, and the trip stays usable while it runs or when it fails.
 */

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { create } from 'zustand';
import type { ActivityCheck } from '../../../shared/api.ts';
import { isValidDate } from '../../../shared/engine/time.ts';
import type { Activity, Itinerary } from '../../../shared/schemas.ts';
import { needsRehydration } from '../../../shared/storage.ts';
import { verifyTrip } from '../api/endpoints.ts';
import { toApiError } from '../api/errors.ts';
import type { ApiError } from '../api/errors.ts';
import { useOnlineStatus } from '../hooks/useOnlineStatus.ts';
import { getProfileForRequest } from '../stores/profile.ts';
import { useTripsStore } from '../stores/trips.ts';
import { effectivePreferences, itineraryForRequest, revalidate } from './itinerary.ts';
import { scheduleLegSync } from './legSync.ts';
import { createRetainer } from './retainer.ts';
import { destinationNow } from './selectors.ts';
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
  /** When the whole trip was last checked in this session. */
  checkedAt: string | null;
  checks: Record<string, ActivityCheckDetails>;
  /** By activity id: the visit that what the plan says about opening hours is about. */
  subjects: Record<string, CheckSubject>;
  /** Edited after its last check, before it was opened here: whether those stops were asked about is not known. */
  editedBefore: boolean;
}

const IDLE: HydrationState = {
  status: 'idle',
  error: null,
  checkedAt: null,
  checks: {},
  subjects: {},
  editedBefore: false,
};

/** Saving a new trip stamps it a moment after it was verified; that is not an edit. */
const SAVE_GRACE_MS = 60_000;

/** How long after the last edit its stops are asked about: a stop is often moved in several steps. */
export const EDIT_CHECK_DEBOUNCE_MS = 1500;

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

/** The visits of a trip as they are planned now, by activity id. */
const visitsOf = (itinerary: Itinerary): Record<string, CheckSubject> =>
  Object.fromEntries(
    itinerary.days.flatMap((day) =>
      day.activities.map((a) => [
        a.id,
        {
          date: day.date,
          time: a.time,
          durationMinutes: a.durationMinutes,
          title: a.title,
          location: a.location,
          placeId: a.place?.id,
        },
      ]),
    ),
  );

type Response = Awaited<ReturnType<typeof verifyTrip>>;

/** The visits an answer is about, with the places they were matched to. */
function subjectsOf(sent: Itinerary, response: Response): Record<string, CheckSubject> {
  const visits = visitsOf(sent);
  return Object.fromEntries(
    response.checks.flatMap(({ activityId, place }) => {
      const visit = Object.hasOwn(visits, activityId) ? visits[activityId] : undefined;
      return visit ? [[activityId, { ...visit, placeId: place?.id ?? visit.placeId }]] : [];
    }),
  );
}

/** Only for places that answered: silence is not the same as hours that nobody has published. */
const detailsOf = (response: Response): Record<string, ActivityCheckDetails> =>
  Object.fromEntries(
    response.checks
      .filter((c) => c.place !== undefined || c.openAtScheduledTime !== undefined)
      .map((c) => [
        c.activityId,
        {
          ...(c.openAtScheduledTime === undefined ? {} : { openAtScheduledTime: c.openAtScheduledTime }),
          ...(c.hoursForDay === undefined ? {} : { hoursForDay: c.hoursForDay }),
        },
      ]),
  );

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

function applyResponse(
  tripId: string,
  sent: Itinerary,
  response: Pick<Response, 'checks' | 'verifiedAt' | 'stayCoordinates' | 'stayPlace'>,
): void {
  const inputs = verifiedInputs(sent);
  useTripsStore.getState().applyBackground(tripId, (trip, context) => {
    const next = applyChecks(trip, inputs, response, sent.logistics.accommodation);
    if (next === trip || !context.current) return next;
    return revalidate(next, effectivePreferences(next, getProfileForRequest().preferences));
  });
}

async function run(tripId: string, itinerary: Itinerary, signal: AbortSignal): Promise<void> {
  const response = await verifyTrip({ itinerary: itineraryForRequest(itinerary) }, { signal });
  if (signal.aborted) return;
  applyResponse(tripId, itinerary, response);
  useTripsStore.getState().setServerWarnings(tripId, response.tripWarnings);
  const subjects = subjectsOf(itinerary, response);
  settle(tripId, itinerary, subjects);
  setState(tripId, {
    status: 'done',
    error: null,
    checkedAt: response.checkedAt,
    subjects,
    checks: detailsOf(response),
  });
}

/* ------------------------------------------------------------------ */
/* What an edit has changed                                            */
/* ------------------------------------------------------------------ */

interface Settled {
  /** The `verifiedAt` these belong to: a plan that comes with another one was checked elsewhere. */
  verifiedAt: string | undefined;
  /** By activity id: the visit about which nothing more has to be asked. */
  visits: Map<string, string>;
  /** The words of a stay that was looked for in vain. */
  stay: string;
}

const settled = new Map<string, Settled>();
/** The running check of what was edited, by trip. */
const editChecks = new Map<string, AbortController>();

const visitKey = (visit: Pick<CheckSubject, 'date' | 'time' | 'durationMinutes' | 'placeId'>) =>
  `${visit.date} ${visit.time} ${visit.durationMinutes} ${visit.placeId ?? ''}`;

/** What a stay can be looked for by, as long as nobody knows where it is. */
const stayWords = ({ logistics: { accommodation: stay } }: Itinerary): string =>
  stay.coordinates ? '' : `${stay.name}\n${stay.address}`.trim();

/** `asked`: the trip as it was when it was asked about. */
function settle(tripId: string, asked: Itinerary, visits: Readonly<Record<string, CheckSubject>>): void {
  settled.set(tripId, {
    verifiedAt: tripOf(tripId)?.verifiedAt,
    visits: new Map(Object.entries(visits).map(([id, visit]) => [id, visitKey(visit)])),
    stay: stayWords(asked),
  });
}

/** What a trip says about its stops and stay is taken to be right when it is opened, or arrives checked. */
function trust(tripId: string): void {
  const itinerary = tripOf(tripId);
  const known = settled.get(tripId);
  if (!itinerary || (known && known.verifiedAt === itinerary.verifiedAt)) return;
  const subjects = visitsOf(itinerary);
  settle(tripId, itinerary, subjects);
  setState(tripId, {
    subjects,
    checks: {},
    checkedAt: null,
    editedBefore:
      Date.parse(itinerary.updatedAt ?? '') - Date.parse(itinerary.verifiedAt ?? '') > SAVE_GRACE_MS,
  });
}

/** Stops whose opening hours have to be asked about again, as a text that changes when they do. */
function openVisits(tripId: string, itinerary: Itinerary | undefined): string {
  const known = settled.get(tripId);
  if (!itinerary || !known) return '';
  const today = destinationNow(itinerary).date;
  return Object.entries(visitsOf(itinerary))
    .filter(
      ([id, visit]) =>
        visit.placeId !== undefined &&
        isValidDate(visit.date) &&
        visit.date >= today &&
        known.visits.get(id) !== visitKey(visit),
    )
    .map(([id, visit]) => `${id} ${visitKey(visit)}`)
    .join('\n');
}

const idsIn = (open: string) =>
  open ? open.split('\n').map((line) => line.slice(0, line.indexOf(' '))) : [];

/** The words of a stay that has not been looked for yet; empty when there is none. */
function openStay(tripId: string, itinerary: Itinerary | undefined): string {
  const words = itinerary ? stayWords(itinerary) : '';
  const known = settled.get(tripId);
  if (!itinerary || !known || words === known.stay) return '';
  const end = itinerary.days.at(-1)?.date ?? '';
  return end >= destinationNow(itinerary).date ? words : '';
}

/** Never rejects. What got no answer stays open, for the next edit or the connection. */
async function checkEdited(tripId: string): Promise<void> {
  const itinerary = tripOf(tripId);
  const open = openVisits(tripId, itinerary);
  const stay = openStay(tripId, itinerary);
  if (!itinerary || !(open || stay)) return;
  editChecks.get(tripId)?.abort();
  const controller = new AbortController();
  const { signal } = controller;
  editChecks.set(tripId, controller);
  try {
    const request = {
      itinerary: itineraryForRequest(itinerary),
      activityIds: idsIn(open),
      ...(stay ? { stay: true } : {}),
    };
    const response = await verifyTrip(request, { signal });
    if (signal.aborted) return;
    // Only these were checked: what is known about the trip as a whole stays as it is.
    const { checks, stayCoordinates, stayPlace } = response;
    applyResponse(tripId, itinerary, { checks, stayCoordinates, stayPlace });
    const subjects = subjectsOf(itinerary, response);
    const known = settled.get(tripId);
    for (const [id, visit] of Object.entries(subjects)) known?.visits.set(id, visitKey(visit));
    if (known && stay) known.stay = stay;
    const before = useHydrationStore.getState().byTrip[tripId] ?? IDLE;
    setState(tripId, {
      subjects: { ...before.subjects, ...subjects },
      checks: { ...before.checks, ...detailsOf(response) },
    });
  } catch {
    // Nothing the traveler has to act on: Trip health lists what has changed since the check.
  } finally {
    if (editChecks.get(tripId) === controller) editChecks.delete(tripId);
  }
}

/* ------------------------------------------------------------------ */
/* The whole trip                                                      */
/* ------------------------------------------------------------------ */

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

  editChecks.get(tripId)?.abort();
  // Asked about now, whatever comes of it: a check that fails is not followed by another one.
  settle(tripId, itinerary, visitsOf(itinerary));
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
  editChecks.get(tripId)?.abort();
  const running = runs.get(tripId);
  if (!running) return;
  running.controller.abort();
  runs.delete(tripId);
  setState(tripId, { status: 'idle' });
}

/** For tests and sign-out. */
export function resetHydration(): void {
  for (const id of [...runs.keys(), ...editChecks.keys()]) cancelHydration(id);
  settled.clear();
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

/**
 * Mount once in the trip workspace: completes the trip once per opening, again on new dates, and
 * asks about the stops and the stay an edit has changed.
 */
export function useTripHydration(tripId: string | null | undefined): TripHydration {
  const exists = useTripsStore((s) => Boolean(tripId && Object.hasOwn(s.trips, tripId)));
  const firstDate = useTripsStore((s) => (tripId ? s.trips[tripId]?.days[0]?.date : undefined));
  const verifiedAt = useTripsStore((s) => (tripId ? s.trips[tripId]?.verifiedAt : undefined));
  const state = useHydrationStore((s) => (tripId ? s.byTrip[tripId] : undefined)) ?? IDLE;
  const open = useTripsStore((s) => (tripId ? openVisits(tripId, s.trips[tripId]) : ''));
  const stay = useTripsStore((s) => (tripId ? openStay(tripId, s.trips[tripId]) : ''));
  const online = useOnlineStatus();
  const checking = state.status === 'checking';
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

  useEffect(() => {
    if (tripId && exists) trust(tripId);
  }, [tripId, exists, verifiedAt]);

  useEffect(() => {
    if (!tripId || !(open || stay)) return undefined;
    // The edit has dropped what was said about them, and moving a stop back does not bring it back.
    for (const id of idsIn(open)) settled.get(tripId)?.visits.delete(id);
    if (checking || !online) return undefined;
    const timer = setTimeout(() => void checkEdited(tripId), EDIT_CHECK_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [tripId, open, stay, checking, online]);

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
