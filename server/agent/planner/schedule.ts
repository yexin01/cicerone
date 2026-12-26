/**
 * Timing one day: the engine's `retimeDay` with holds for meals, pace buffers and opening times,
 * and the list of what is still wrong with a timed day.
 */
import {
  checkOpen,
  EARLIEST_EVENING,
  EVENING_TAG,
  formatTime,
  isFixedActivity,
  isForTheEvening,
  legMinutes,
  MINUTES_PER_DAY,
  openIntervalsForDate,
  retimeDay,
  roundUpMinutes,
  type RetimeResult,
  SMALL_HOURS_END,
  timelineStarts,
  tryParseTime,
} from '../../../shared/engine/index.ts';
import type { Activity, ActivityType, DayPlan, OpeningHours } from '../../../shared/schemas.ts';
import type { DayWindow } from './context.ts';

export type Slot = 'breakfast' | 'lunch' | 'dinner' | 'evening' | 'night' | 'any';
export type HoursLookup = (activity: Activity) => OpeningHours | undefined;

/** Where a proposed time falls on the day: a 00:30 bar or supper comes after the evening. */
export const onTimeline = (type: ActivityType, minutes: number) =>
  (type === 'food' || type === 'nightlife') && minutes < SMALL_HOURS_END
    ? minutes + MINUTES_PER_DAY
    : minutes;

/** Which part of the day a stop belongs to, from its kind and the time the planner had in mind. */
export function slotOf(
  activity: Pick<Activity, 'type' | 'tags' | 'time' | 'timeChosen'>,
  time: number | undefined,
): Slot {
  const { type } = activity;
  const proposed = time === undefined ? undefined : onTimeline(type, time);
  if (type === 'nightlife') return 'night';
  if (proposed === undefined) return 'any';
  // an hour that was asked for is kept as it is, and never given up for one by day
  if (type !== 'food') return isForTheEvening(activity) && !activity.timeChosen ? 'evening' : 'any';
  if (proposed < 11 * 60) return 'breakfast';
  if (proposed < 15 * 60) return 'lunch';
  return proposed >= 17 * 60 + 30 ? 'dinner' : 'any';
}

const HOLDS: Partial<Record<Slot, [earliest: number, latest: number]>> = {
  lunch: [11 * 60 + 45, 14 * 60],
  dinner: [18 * 60 + 30, 21 * 60],
  evening: [EARLIEST_EVENING, 22 * 60],
  night: [20 * 60, 23 * 60],
};

/** "Not before" for what has its time of day, so closing gaps never pulls dinner into the afternoon. */
export function holdFor(slot: Slot, proposed: number | undefined): number | undefined {
  const range = HOLDS[slot];
  return range && Math.min(range[1], Math.max(range[0], proposed ?? range[0]));
}

/** Files a stop under the part of the day its own time puts it in, with the hold that goes with it. */
export function fileStop(
  activity: Activity,
  { slots, holds }: { slots: Map<string, Slot>; holds: Map<string, number> },
): void {
  const { id, type, time, timeChosen } = activity;
  const minutes = tryParseTime(time) ?? undefined;
  const slot = slotOf(activity, minutes);
  const proposed = minutes === undefined ? undefined : onTimeline(type, minutes);
  const hold = timeChosen ? proposed : holdFor(slot, proposed);
  slots.set(id, slot);
  if (hold === undefined) holds.delete(id);
  else holds.set(id, hold);
}

/** What was meant for the evening and has to be seen by day. */
export const byDay = (activity: Activity): Activity => ({
  ...activity,
  tags: activity.tags?.filter((tag) => tag !== EVENING_TAG),
});

export interface ScheduleOptions {
  window: DayWindow;
  hours: HoursLookup;
  holds?: ReadonlyMap<string, number>;
  /** Slack the traveler's pace asks for between stops. */
  buffer: number;
  /** Stops that must keep their time, besides locked and blocked ones. */
  fixedIds?: readonly string[];
}

const MAX_WAIT_MINUTES = 180;

/** The first start at or after `from` when the whole visit fits, waiting at most a few hours. */
function openingFrom(
  hours: OpeningHours,
  date: string,
  from: number,
  duration: number,
  latestEnd: number,
): number {
  if (checkOpen(hours, date, from, duration).status === 'open') return from;
  for (const interval of openIntervalsForDate(hours, date)) {
    const start = roundUpMinutes(Math.max(interval.startMin, from), 5);
    if (start < interval.endMin && checkOpen(hours, date, start, duration).status === 'open') {
      return start - from <= MAX_WAIT_MINUTES && start + duration <= latestEnd ? start : from;
    }
  }
  return from;
}

function retime(day: DayPlan, o: ScheduleOptions, buffer: number): RetimeResult {
  const notBefore: Record<string, string> = {};
  for (const [id, minutes] of o.holds ?? []) notBefore[id] = formatTime(minutes);
  const run = () =>
    retimeDay(day, {
      dayStart: formatTime(o.window.start),
      dayEnd: formatTime(o.window.end % 1440),
      notBefore,
      fixedIds: o.fixedIds,
    });
  const fixed = new Set(o.fixedIds ?? []);

  let result = run();
  // each pass can only push stops later; more than two are rare, one per stop is the most it takes
  for (let pass = 0; pass <= day.activities.length; pass++) {
    let changed = false;
    let busyUntil = 0;
    const timeline = timelineStarts(result.day.activities);
    result.day.activities.forEach((activity, i) => {
      let start = timeline[i] ?? o.window.start;
      if (!isFixedActivity(activity) && !fixed.has(activity.id)) {
        const previous = result.day.activities[i - 1];
        let wanted = previous
          ? Math.max(start, o.window.start, roundUpMinutes(busyUntil + legMinutes(previous) + buffer, 5))
          : start;
        const hours = o.hours(activity);
        if (hours) {
          const end = latestEnd(activity, o.window);
          wanted = openingFrom(hours, day.date, wanted, activity.durationMinutes, end);
        }
        if (wanted > start) {
          notBefore[activity.id] = formatTime(wanted % MINUTES_PER_DAY);
          changed = true;
          start = wanted;
        }
      }
      busyUntil = Math.max(busyUntil, start + activity.durationMinutes);
    });
    if (!changed) break;
    result = run();
  }
  return result;
}

export function scheduleDay(day: DayPlan, o: ScheduleOptions): DayPlan {
  const result = retime(day, o, o.buffer);
  const collides = Object.values(result.warnings)
    .flat()
    .some((w) => w.code === 'locked_conflict' || w.code === 'overlap');
  // slack is a nicety: it must never push a stop into one that cannot move
  return collides && o.buffer > 0 ? retime(day, o, 0).day : result.day;
}

export type IssueKind = 'closed' | 'partial' | 'late' | 'early' | 'mealtime' | 'overlap';

export interface Issue {
  id: string;
  kind: IssueKind;
  weight: number;
  /** How far a stop is too late, or runs into another one. */
  minutes: number;
}

export const ISSUE_WEIGHTS: Record<IssueKind, number> = {
  closed: 100,
  overlap: 80,
  late: 50,
  early: 40,
  partial: 30,
  mealtime: 20,
};

/** Closed all day: no amount of reordering within the date helps. */
export const closedAllDay = (hours: OpeningHours, date: string) =>
  openIntervalsForDate(hours, date).length === 0;

/** A night out may run past the usual end of the day, but never past a departure. */
function latestEnd(activity: Activity, window: DayWindow): number {
  if (window.cutoff !== undefined && window.cutoff <= window.end) return window.cutoff;
  return activity.type === 'nightlife' ? (window.cutoff ?? Math.max(26 * 60, window.end)) : window.end;
}

export function dayIssues(
  day: DayPlan,
  o: Pick<ScheduleOptions, 'window' | 'hours' | 'fixedIds'> & { slot?: (activity: Activity) => Slot },
): Issue[] {
  const fixed = new Set(o.fixedIds ?? []);
  const issues: Issue[] = [];
  const add = (id: string, kind: IssueKind, minutes = 0) =>
    issues.push({ id, kind, weight: ISSUE_WEIGHTS[kind], minutes });
  const isFixed = (activity: Activity) => isFixedActivity(activity) || fixed.has(activity.id);
  const timeline = timelineStarts(day.activities);
  const spans = day.activities.map((activity, i) => {
    const start = timeline[i] ?? 0;
    return { activity, start, end: start + activity.durationMinutes };
  });
  let busyUntil = 0;

  for (const [i, { activity, start, end }] of spans.entries()) {
    // the list is the order of the day: it must be over before any fixed stop further down
    const overlap = spans
      .slice(i + 1)
      .reduce((most, s) => (isFixed(s.activity) ? Math.max(most, end - s.start) : most), busyUntil - start);
    busyUntil = Math.max(busyUntil, end);
    if (isFixed(activity)) continue;

    if (overlap > 0) add(activity.id, 'overlap', overlap);
    const over = end - latestEnd(activity, o.window);
    if (over > 0) add(activity.id, 'late', over);
    if (start < o.window.start) add(activity.id, 'early');
    const slot = o.slot?.(activity);
    if ((slot === 'lunch' && start > 15 * 60) || (slot === 'dinner' && start < 17 * 60 + 30)) {
      add(activity.id, 'mealtime');
    }
    const hours = o.hours(activity);
    if (!hours) continue;
    const { status } = checkOpen(hours, day.date, start, activity.durationMinutes);
    if (status === 'closed' || status === 'partial') add(activity.id, status);
  }
  return issues;
}

export const issueCost = (issues: readonly Issue[]) => issues.reduce((sum, i) => sum + i.weight, 0);
