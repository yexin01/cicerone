/**
 * Helpers shared by the engine modules. Only what `schedule.ts` re-exports is public; everything else is
 * private to the engine.
 */

import type { NewActivity } from '../ops.ts';
import type { Activity, ActivityType } from '../schemas.ts';
import { MINUTES_PER_DAY, tryParseTime } from './time.ts';

/** Starts before this may be the tail of the previous evening rather than the morning. */
export const SMALL_HOURS_END = 5 * 60;
export const EVENING = 18 * 60;

/** Types whose time of day is part of what they are. */
const TIME_BOUND: ReadonlySet<ActivityType> = new Set<ActivityType>([
  'food',
  'nightlife',
  'transport',
  'logistics',
]);

/** The planner's mark on what it means for the evening: a view at sunset, a walk by night, a concert. */
export const EVENING_TAG = 'evening';
export const EARLIEST_EVENING = 17 * 60;

/** A marked stop that has been moved to an earlier part of the day is one like any other. */
export const isForTheEvening = ({ tags, time }: Pick<NewActivity, 'tags' | 'time'>): boolean =>
  (tags?.includes(EVENING_TAG) ?? false) && (tryParseTime(time) ?? 0) >= EARLIEST_EVENING;

/** When most museums, palaces and churches have closed: what to go by where their hours are not known. */
export const SIGHTS_CLOSE = 18 * 60;

/** A visit may end this much sooner than planned and still be worth it. */
const SMALL_PART = 1 / 3;

/**
 * How much of a visit, from 0 to 1, comes after sights indoors have usually closed; 0 where that is a
 * small part of it. What was meant for the evening is open then.
 */
export function lostToClosing(visit: Activity, start: number): number {
  const { type, tags, durationMinutes } = visit;
  if (type !== 'culture' || tags?.includes('outdoor') || isForTheEvening(visit)) return 0;
  const lost = Math.min(1, (start + durationMinutes - SIGHTS_CLOSE) / Math.max(1, durationMinutes));
  return lost > SMALL_PART ? lost : 0;
}

/** Whether a stop is never pulled earlier to close a gap: its hour is the point of it, or was asked for. */
export const isTimeBound = (activity: Pick<NewActivity, 'type' | 'tags' | 'time' | 'timeChosen'>): boolean =>
  TIME_BOUND.has(activity.type) || activity.timeChosen === true || isForTheEvening(activity);

/** Whether a stop of this type in the small hours is a late one, not an early one. */
export const isNightOwl = (type: ActivityType) => type === 'nightlife' || type === 'food';

/**
 * Where each activity starts on the day's timeline, in minutes. `HH:MM` cannot say "tomorrow", so the
 * run of small-hours stops that closes a list with a daytime part counts from 24:00 up, provided
 * that part reaches the evening or the run holds a night out or a meal.
 */
export function timelineStarts(activities: ReadonlyArray<Activity>): Array<number | null> {
  const clock = activities.map((activity) => tryParseTime(activity.time));
  // A small-hours stop with daytime stops after it is early or misplaced, not past midnight.
  let tail = clock.length;
  while (tail > 0 && (clock[tail - 1] ?? 0) < SMALL_HOURS_END) tail--;

  const pastMidnight =
    tail > 0 &&
    (activities.slice(tail).some((activity) => isNightOwl(activity.type)) ||
      activities.slice(0, tail).some((a, i) => (clock[i] ?? 0) + a.durationMinutes >= EVENING));
  return clock.map((start, i) =>
    pastMidnight && i >= tail && start !== null ? start + MINUTES_PER_DAY : start,
  );
}

/** The first stop of an evening out, or -1. By the time dinner is over, a museum is closed and a park is dark. */
export function dinnerIndex(activities: ReadonlyArray<Activity>): number {
  const starts = timelineStarts(activities);
  return activities.findIndex((a, i) => isNightOwl(a.type) && (starts[i] ?? 0) >= EVENING);
}

/**
 * Whether nothing but a dinner or another evening out is planned, so that the day ahead of it is still
 * free. A journey or an arrival in the evening says that it is not.
 */
export function isFreeByDay(activities: ReadonlyArray<Activity>): boolean {
  const [first] = activities;
  if (!first || first.type === 'transport' || first.type === 'logistics') return false;
  return (timelineStarts(activities)[0] ?? 0) >= EVENING;
}

/** Index at which an activity asked to start at `time` keeps the list in timeline order. */
export function indexByTime(activities: ReadonlyArray<Activity>, time: string, type: ActivityType): number {
  let minutes = tryParseTime(time) ?? 0;
  if (minutes < SMALL_HOURS_END && isNightOwl(type)) minutes += MINUTES_PER_DAY;
  const later = timelineStarts(activities).findIndex((start) => (start ?? 0) > minutes);
  return later === -1 ? activities.length : later;
}

/** A title safe to quote inside a one-line message. */
export function quoted(title: string): string {
  const clean = title.replace(/\s+/g, ' ').trim() || 'Untitled stop';
  return `"${clean.length > 80 ? `${clean.slice(0, 79).replace(/[\uD800-\uDBFF]$/, '')}…` : clean}"`;
}

/** Drops the leg (and its v1 predecessors) of an activity; returns the same object if it had none. */
export function stripLeg(activity: Activity): Activity {
  if (!activity.leg && activity.transportToNext === undefined && activity.selectedTransport === undefined) {
    return activity;
  }
  const next = { ...activity };
  delete next.leg;
  delete next.transportToNext;
  delete next.selectedTransport;
  return next;
}

/** For every activity, the id of the one that follows it on the same day. */
export function nextActivityIds(
  days: ReadonlyArray<ReadonlyArray<Activity>>,
): Map<string, string | undefined> {
  const next = new Map<string, string | undefined>();
  for (const activities of days) {
    activities.forEach((activity, i) => next.set(activity.id, activities[i + 1]?.id));
  }
  return next;
}

/**
 * A leg describes the hop to the following stop, so it is stale as soon as that stop changes, or
 * either end of the hop moved to another place (`relocated`). The last stop never keeps a leg.
 */
export function clearStaleLegs(
  previousNext: ReadonlyMap<string, string | undefined>,
  activities: Activity[],
  relocated: ReadonlySet<string> = new Set(),
): Activity[] {
  return activities.map((activity, i) => {
    const next = activities[i + 1]?.id;
    const stale =
      next === undefined ||
      previousNext.get(activity.id) !== next ||
      relocated.has(activity.id) ||
      relocated.has(next);
    return stale ? stripLeg(activity) : activity;
  });
}
