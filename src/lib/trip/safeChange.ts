/**
 * Whether a one-tap change to a plan may be offered. A dry run of it has to show that the warning
 * goes away, that no other problem appears, that locked stops and booked travel stay where they
 * are, that nothing is sent out before the day starts or to an hour that is over, that the times the
 * change names come out as said, and that the rest of the day is not thrown far back. Journeys the
 * dry run does not know yet (a swap creates new neighbours) are filled with straight-line estimates
 * first, so that a warning cannot vanish just because travel is unknown.
 */

import { estimateLegOptions } from '../../../shared/engine/geo.ts';
import { applyOps } from '../../../shared/engine/ops.ts';
import { dayEndMinutes, isFixedActivity, timelineStarts } from '../../../shared/engine/schedule.ts';
import {
  MINUTES_PER_DAY,
  diffDays,
  isValidDate,
  normalizeTime,
  tryParseTime,
} from '../../../shared/engine/time.ts';
import { legPreferences, pickDefaultOption } from '../../../shared/engine/transport.ts';
import {
  ARRIVAL_BUFFER_MINUTES,
  departureLimit,
  validateItinerary,
  type DayFindings,
  type ValidationResult,
} from '../../../shared/engine/validate.ts';
import type { ItineraryOp } from '../../../shared/ops.ts';
import type {
  Activity,
  ActivityWarningCode,
  DayPlan,
  Itinerary,
  OpeningHours,
  TravelPreferences,
} from '../../../shared/schemas.ts';
import { keepTimes } from './keepTimes.ts';
import type { LocalMoment } from './selectors.ts';

export interface ChangeContext {
  trip: Itinerary;
  preferences: TravelPreferences;
  /** Opening hours by place id, where they have been looked up. */
  hours?: Readonly<Record<string, OpeningHours>> | undefined;
  /** The clock at the destination: what is over by then stays as it was. */
  moment?: LocalMoment | undefined;
}

/** Warnings that are about two stops getting in each other's way. */
const CLASHES: ReadonlySet<ActivityWarningCode> = new Set<ActivityWarningCode>([
  'overlap',
  'tight_connection',
  'locked_conflict',
]);

/** No fix makes a stop earlier than this when the traveler has not said when their day starts. */
const EARLIEST_SENSIBLE = 8 * 60;

/** How much later a fix may make a stop it does not name. */
const MAX_KNOCK_ON = 60;

/** Times the traveler or a booking set: no fix moves these. */
export const staysPut = (activity: Activity): boolean =>
  isFixedActivity(activity) || activity.type === 'logistics' || activity.type === 'transport';

export interface Located {
  day: DayPlan;
  index: number;
  activity: Activity;
  /** Minutes on the day's timeline; past 1440 after midnight. */
  start: number;
  end: number;
}

export function locate(trip: Itinerary, activityId: string): Located | null {
  for (const day of trip.days) {
    const index = day.activities.findIndex((a) => a.id === activityId);
    const activity = day.activities[index];
    if (!activity) continue;
    const start = timelineStarts(day.activities)[index];
    return start === null || start === undefined
      ? null
      : { day, index, activity, start, end: start + activity.durationMinutes };
  }
  return null;
}

/**
 * Fills journeys that have no travel data with straight-line estimates, for checking only. `filled`
 * remembers the days this was done for.
 */
export function withEstimatedLegs(
  trip: Itinerary,
  preferences: TravelPreferences,
  filled = new WeakMap<DayPlan, DayPlan>(),
): Itinerary {
  const modes = legPreferences(preferences, trip.logistics.arrival.type);
  const fill = (day: DayPlan): DayPlan => ({
    ...day,
    activities: day.activities.map((activity, i) => {
      const next = day.activities[i + 1];
      if (activity.leg?.options.length || !next?.coordinates || !activity.coordinates) return activity;
      const options = estimateLegOptions(activity.coordinates, next.coordinates);
      const selected = pickDefaultOption(options, modes);
      return { ...activity, leg: { options, ...(selected ? { selectedOptionId: selected.id } : {}) } };
    }),
  });
  const days = trip.days.map((day) => {
    const done = filled.get(day) ?? fill(day);
    filled.set(day, done);
    return done;
  });
  return { ...trip, days };
}

/** Problems and warnings, identified so that "before" and "after" can be compared. */
function serious(result: ValidationResult): Set<string> {
  const keys = new Set<string>();
  for (const [id, warnings] of Object.entries(result.byActivity)) {
    for (const w of warnings) if (w.severity !== 'info') keys.add(`${id}|${w.code}|${w.severity}`);
  }
  for (const w of result.trip) if (w.severity !== 'info') keys.add(`trip|${w.code}|${w.severity}`);
  return keys;
}

interface DryRun {
  check: (trip: Itinerary) => { trip: Itinerary; result: ValidationResult };
  /** What is wrong with the plan as it is. */
  before: Set<string>;
}

const dryRuns = new WeakMap<ChangeContext, DryRun>();

/**
 * What the many changes tried on one plan share. Each of them leaves most days alone, and those are
 * checked once for all: on a long trip that is nearly all of the work.
 */
function dryRunOf(context: ChangeContext): DryRun {
  const known = dryRuns.get(context);
  if (known) return known;
  const { preferences, hours } = context;
  const filled = new WeakMap<DayPlan, DayPlan>();
  const options = {
    preferences,
    ...(hours ? { hoursByPlaceId: { ...hours } } : {}),
    checked: new WeakMap<DayPlan, DayFindings>(),
  };
  const check = (version: Itinerary) => {
    const trip = withEstimatedLegs(version, preferences, filled);
    return { trip, result: validateItinerary(trip, options) };
  };
  const made = { check, before: serious(check(context.trip).result) };
  dryRuns.set(context, made);
  return made;
}

interface Window {
  from: number | null;
  until: number | null;
}

/** When stops on this day may start and have to be over. */
export function windowFor(trip: Itinerary, day: DayPlan, preferences: TravelPreferences): Window {
  const numbers = trip.days.map((d) => d.dayNumber);
  const { arrival } = trip.logistics;
  const opens = tryParseTime(preferences.dayStart);
  let from = opens;
  let until = dayEndMinutes(preferences.dayEnd, opens ?? 9 * 60);
  if (day.dayNumber === Math.min(...numbers)) {
    const landing = tryParseTime(normalizeTime(arrival.time));
    if (landing !== null) from = Math.max(from ?? 0, landing + ARRIVAL_BUFFER_MINUTES[arrival.type]);
  }
  const home = departureLimit(trip.logistics, day.dayNumber, numbers);
  if (home) until = Math.min(until ?? home.over, home.over);
  return { from, until };
}

/** The earliest a fix may newly put a stop on this day. */
export function dayFloor(trip: Itinerary, day: DayPlan, preferences: TravelPreferences): number {
  const set = tryParseTime(preferences.dayStart) ?? EARLIEST_SENSIBLE;
  return Math.max(set, windowFor(trip, day, preferences).from ?? 0);
}

/** Whether this minute of the day's timeline is over at the destination. */
function isOver(day: DayPlan, minute: number, moment: LocalMoment | undefined): boolean {
  if (!moment || !isValidDate(day.date) || !isValidDate(moment.date)) return false;
  return minute < diffDays(day.date, moment.date) * MINUTES_PER_DAY + (tryParseTime(moment.time) ?? 0);
}

export interface Trial {
  /** The stop as it would be. */
  at: Located;
  alsoMoves: string[];
}

/**
 * Applies the change to a copy and returns it only if it helps the stop and harms nothing: the
 * stop as it would be, the other stops whose time changes, and the ops to apply (which include the
 * ones that keep later stops at their times). Only for changes to stops and days, not to the trip
 * itself.
 */
export function tryChange(
  context: ChangeContext,
  id: string,
  code: ActivityWarningCode,
  asked: ItineraryOp[],
): (Trial & { ops: ItineraryOp[] }) | null {
  const { trip, preferences, moment } = context;
  const ops = keepTimes(trip, asked, preferences);
  const result = applyOps(trip, ops, { preferences });
  if (result.errors.length > 0 || result.applied === 0) return null;
  const { check, before } = dryRunOf(context);
  const { trip: next, result: after } = check(result.itinerary);

  // The times the change asks for by name: it promises them, so they have to come out that way.
  const promised = new Map(
    asked.flatMap((op) =>
      op.op === 'update_activity' && op.patch.time ? [[op.activityId, op.patch.time] as const] : [],
    ),
  );
  // Stops that are sent somewhere else altogether: to another day, or into another's place.
  const relocated = new Set(
    asked.flatMap((op) => {
      if (op.op === 'move_activity') return [op.activityId];
      if (op.op !== 'reorder_day') return [];
      const day = trip.days.find((d) => d.dayNumber === op.dayNumber);
      return op.activityIds.filter((other, i) => day?.activities[i]?.id !== other);
    }),
  );

  const family = CLASHES.has(code) ? CLASHES : new Set([code]);
  if (after.byActivity[id]?.some((w) => family.has(w.code) && w.severity !== 'info')) return null;
  if ([...serious(after)].some((key) => !before.has(key))) return null;

  const alsoMoves: string[] = [];
  for (const day of trip.days) {
    if (result.itinerary.days.includes(day)) continue;
    for (const activity of day.activities) {
      const was = locate(trip, activity.id);
      const now = locate(next, activity.id);
      if (!was || !now) continue;
      const moved = now.day.dayNumber !== day.dayNumber || now.activity.time !== activity.time;
      const changed = moved || now.activity.durationMinutes !== activity.durationMinutes;
      if (!changed) continue;
      if (staysPut(activity)) return null;
      // A visit under way can still end sooner; nothing is put at an hour that is over.
      if (isOver(now.day, moved ? now.start : now.end, moment)) return null;
      if (now.start < was.start && now.start < dayFloor(trip, now.day, preferences)) return null;
      const time = promised.get(activity.id);
      if (time !== undefined && now.activity.time !== time) return null;
      const named = time !== undefined || relocated.has(activity.id);
      if (!named && now.start - was.start > MAX_KNOCK_ON) return null;
      if (moved && activity.id !== id && time === undefined) {
        alsoMoves.push(`${activity.title} to ${now.activity.time}`);
      }
    }
  }
  const at = locate(next, id);
  return at && !isOver(at.day, at.end, moment) ? { at, alsoMoves, ops } : null;
}
