/**
 * Deterministic day scheduling.
 *
 * Activities run in array order. Locked and `blocked` activities are fixed anchors whose time never
 * changes; everything else starts as soon as the previous stop is over and the traveler has arrived.
 * Nothing here mutates its input.
 */

import type { Activity, ActivityWarning, DayPlan, LatLng } from '../schemas.ts';
import { formatDuration } from '../format.ts';
import { haversineMeters } from './geo.ts';
import { clearStaleLegs, nextActivityIds, quoted, stripLeg } from './internal.ts';
import { LAST_MINUTE, MINUTES_PER_DAY, formatTime, roundUpMinutes, tryParseTime } from './time.ts';
import { getSelectedOption, legMinutes } from './transport.ts';

export const DEFAULT_DAY_START = '09:00';
export const DEFAULT_DAY_END = '22:00';

export interface RetimeOptions {
  /** Start of the first activity. Default: the earliest time already on the day, else 09:00. */
  dayStart?: string;
  /** Activities ending later are flagged `outside_day_window`. "00:00" means midnight. */
  dayEnd?: string;
  /** Start times are rounded up to a multiple of this. Default 5. */
  roundToMinutes?: number;
  /** Travel time assumed where no leg is known. Default 15. */
  defaultTravelMinutes?: number;
  /** Extra activities to treat as fixed, on top of locked and blocked ones. */
  fixedIds?: ReadonlyArray<string>;
  /** Activity id -> `HH:MM` before which it must not start (it may still be pushed later). */
  notBefore?: Readonly<Record<string, string>>;
}

export interface RetimeResult {
  day: DayPlan;
  warnings: Record<string, ActivityWarning[]>;
}

export interface FreeSlot {
  start: string;
  end: string;
  startMin: number;
  endMin: number;
  minutes: number;
  afterActivityId?: string;
  beforeActivityId?: string;
}

export function isFixedActivity(activity: Activity): boolean {
  return activity.isLocked || activity.type === 'blocked';
}

/** Minutes of the day at which the window closes; a value at or before the start means next day. */
export function dayEndMinutes(dayEnd: string | undefined, startMin: number): number | null {
  const end = tryParseTime(dayEnd);
  if (end === null) return null;
  return end === 0 || end <= startMin ? end + MINUTES_PER_DAY : end;
}

function earliestStart(activities: ReadonlyArray<Activity>): number | null {
  let earliest: number | null = null;
  for (const activity of activities) {
    const start = tryParseTime(activity.time);
    if (start !== null && (earliest === null || start < earliest)) earliest = start;
  }
  return earliest;
}

export function retimeDay(day: DayPlan, opts: RetimeOptions = {}): RetimeResult {
  const step = opts.roundToMinutes !== undefined && opts.roundToMinutes > 0 ? opts.roundToMinutes : 5;
  const defaultTravel = Math.max(0, opts.defaultTravelMinutes ?? 15);
  const dayStart = tryParseTime(opts.dayStart) ?? earliestStart(day.activities) ?? 9 * 60;
  const dayEnd = dayEndMinutes(opts.dayEnd, dayStart);
  const fixedIds = new Set(opts.fixedIds ?? []);
  const warnings: Record<string, ActivityWarning[]> = {};
  const warn = (id: string, warning: ActivityWarning) => {
    (Object.hasOwn(warnings, id) ? warnings[id]! : (warnings[id] = [])).push(warning);
  };

  let previous: Activity | null = null;
  // The traveler is busy until the latest end so far, which may not be the previous item's.
  let busyUntil = 0;
  let busyWith: Activity | null = null;
  let changed = false;

  const activities = day.activities.map((activity) => {
    const travel = previous ? legMinutes(previous, defaultTravel) : 0;
    const fixed = isFixedActivity(activity) || fixedIds.has(activity.id);
    const current = tryParseTime(activity.time);
    let start: number;

    if (fixed && current !== null) {
      start = current;
      if (busyWith && busyUntil + travel > start) {
        const overlapping = busyUntil > start;
        const journey = travel > 0 ? ` and getting there takes ${formatDuration(travel)}` : '';
        warn(activity.id, {
          code: 'locked_conflict',
          severity: overlapping ? 'error' : 'warn',
          message: `${quoted(activity.title)} is fixed at ${formatTime(start)}, but ${quoted(busyWith.title)} only ends at ${formatTime(busyUntil)}${journey}.`,
        });
        if (overlapping) {
          warn(activity.id, {
            code: 'overlap',
            severity: 'error',
            message: `${quoted(busyWith.title)} runs until ${formatTime(busyUntil)}, overlapping ${quoted(activity.title)} at ${formatTime(start)}.`,
          });
        }
      }
    } else {
      const floor =
        opts.notBefore && Object.hasOwn(opts.notBefore, activity.id)
          ? tryParseTime(opts.notBefore[activity.id])
          : null;
      const earliest = previous ? roundUpMinutes(busyUntil + travel, step) : dayStart;
      start = Math.max(earliest, floor ?? 0);
    }

    const end = start + activity.durationMinutes;
    if (end > MINUTES_PER_DAY || start > LAST_MINUTE) {
      warn(activity.id, {
        code: 'outside_day_window',
        severity: 'warn',
        message: `${quoted(activity.title)} would run past midnight.`,
      });
    } else if (dayEnd !== null && end > dayEnd) {
      warn(activity.id, {
        code: 'outside_day_window',
        severity: 'warn',
        message: `${quoted(activity.title)} ends at ${formatTime(end)}, after the day is meant to end at ${opts.dayEnd}.`,
      });
    }

    previous = activity;
    if (!busyWith || end >= busyUntil) {
      busyUntil = end;
      busyWith = activity;
    }

    const time = formatTime(start);
    if (time === activity.time) return activity;
    changed = true;
    return { ...activity, time };
  });

  return { day: changed ? { ...day, activities } : day, warnings };
}

/** Orders a day by start time (stable). Legs whose next stop changes are dropped. */
export function sortDayByTime(day: DayPlan): DayPlan {
  const key = (a: Activity) => tryParseTime(a.time) ?? Number.MAX_SAFE_INTEGER;
  const sorted = [...day.activities].sort((a, b) => key(a) - key(b));
  if (sorted.every((activity, i) => activity === day.activities[i])) return day;
  return { ...day, activities: clearStaleLegs(nextActivityIds([day.activities]), sorted) };
}

/** When the last thing on the day finishes (capped at 23:59), or `null` for an empty day. */
export function dayEndTime(day: DayPlan): string | null {
  let latest: number | null = null;
  for (const activity of day.activities) {
    const start = tryParseTime(activity.time);
    if (start === null) continue;
    latest = Math.max(latest ?? 0, start + activity.durationMinutes);
  }
  return latest === null ? null : formatTime(latest);
}

/** Unbooked stretches inside the day window, with known travel time already taken out. */
export function findFreeSlots(
  day: DayPlan,
  opts: { dayStart?: string; dayEnd?: string; minMinutes?: number } = {},
): FreeSlot[] {
  const from = tryParseTime(opts.dayStart) ?? 9 * 60;
  const to = Math.min(
    MINUTES_PER_DAY,
    dayEndMinutes(opts.dayEnd ?? DEFAULT_DAY_END, from) ?? MINUTES_PER_DAY,
  );
  const minimum = Math.max(1, opts.minMinutes ?? 30);

  const busy = day.activities
    .map((activity, i) => {
      const start = tryParseTime(activity.time);
      if (start === null) return null;
      const travel =
        i < day.activities.length - 1 ? (getSelectedOption(activity.leg)?.durationMinutes ?? 0) : 0;
      return { start, end: start + activity.durationMinutes + travel, id: activity.id };
    })
    .filter((b): b is { start: number; end: number; id: string } => b !== null)
    .sort((a, b) => a.start - b.start);

  const slots: FreeSlot[] = [];
  let cursor = from;
  let after: string | undefined;
  const addSlot = (end: number, before: string | undefined) => {
    const minutes = end - cursor;
    if (minutes < minimum) return;
    slots.push({
      start: formatTime(cursor),
      end: formatTime(end),
      startMin: cursor,
      endMin: end,
      minutes,
      ...(after ? { afterActivityId: after } : {}),
      ...(before ? { beforeActivityId: before } : {}),
    });
  };

  for (const block of busy) {
    addSlot(Math.min(block.start, to), block.id);
    if (block.end >= cursor) {
      cursor = block.end;
      after = block.id;
    }
  }
  addSlot(to, undefined);
  return slots;
}

/** Extra straight-line distance caused by visiting `point` between positions `index - 1` and `index`. */
function detourMeters(activities: ReadonlyArray<Activity>, index: number, point: LatLng | undefined): number {
  if (!point) return 0;
  const previous = activities
    .slice(0, index)
    .reverse()
    .find((a) => a.coordinates)?.coordinates;
  const next = activities.slice(index).find((a) => a.coordinates)?.coordinates;
  if (previous && next) {
    return haversineMeters(previous, point) + haversineMeters(point, next) - haversineMeters(previous, next);
  }
  if (previous) return haversineMeters(previous, point);
  if (next) return haversineMeters(point, next);
  return 0;
}

/**
 * Adds an activity to a day and reschedules it. An activity with a `time` goes where that time
 * belongs; one without goes where it causes the fewest conflicts, then the least detour, then the
 * latest finish. Existing stops are only ever pushed later, never pulled earlier.
 */
export function insertActivityAtBestSlot(
  day: DayPlan,
  activity: Omit<Activity, 'time'> & { time?: string },
  opts: RetimeOptions = {},
): RetimeResult & { index: number } {
  const wanted = tryParseTime(activity.time);
  const existingStart = earliestStart(day.activities);
  const fallbackStart = tryParseTime(DEFAULT_DAY_START) ?? 0;
  const dayStart =
    tryParseTime(opts.dayStart) ??
    (wanted !== null ? Math.min(wanted, existingStart ?? wanted) : (existingStart ?? fallbackStart));

  const notBefore: Record<string, string> = {};
  for (const existing of day.activities) notBefore[existing.id] = existing.time;
  if (wanted !== null) notBefore[activity.id] = formatTime(wanted);
  Object.assign(notBefore, opts.notBefore);

  const item = stripLeg({ ...activity, time: formatTime(wanted ?? dayStart) });
  const previousNext = nextActivityIds([day.activities]);

  const insertAt = (index: number) => {
    const list = [...day.activities.slice(0, index), item, ...day.activities.slice(index)];
    const result = retimeDay(
      { ...day, activities: clearStaleLegs(previousNext, list) },
      { ...opts, dayStart: formatTime(dayStart), notBefore },
    );
    return { ...result, index };
  };

  if (wanted !== null) {
    const later = day.activities.findIndex((a) => (tryParseTime(a.time) ?? 0) > wanted);
    return insertAt(later === -1 ? day.activities.length : later);
  }

  let best: { result: RetimeResult & { index: number }; score: number[] } | null = null;
  for (let index = 0; index <= day.activities.length; index++) {
    const result = insertAt(index);
    const conflicts = Object.values(result.warnings).flat().length;
    const finish = tryParseTime(dayEndTime(result.day) ?? '') ?? 0;
    // Distances are compared in 100 m steps so that rounding noise cannot outweigh the finish time.
    const score = [
      conflicts,
      Math.round(detourMeters(day.activities, index, item.coordinates) / 100),
      finish,
      -index,
    ];
    if (!best || lexicographicallyLess(score, best.score)) best = { result, score };
  }
  return best?.result ?? insertAt(day.activities.length);
}

function lexicographicallyLess(a: number[], b: number[]): boolean {
  const i = a.findIndex((value, index) => value !== b[index]);
  return i !== -1 && (a[i] ?? 0) < (b[i] ?? 0);
}
