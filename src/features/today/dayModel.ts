/**
 * Where the traveler is in the trip right now: before, during or after it, which day's plan is in
 * force (a night out can run past midnight) and which stops are done, under way or still to come.
 */

import { timelineStarts } from '../../../shared/engine/schedule.ts';
import { addDays, diffDays, MINUTES_PER_DAY } from '../../../shared/engine/time.ts';
import type { Activity, DayPlan, Itinerary } from '../../../shared/schemas.ts';
import { dayForDate, tripDateRange } from '../../lib/trip/selectors.ts';
import type { TripClock } from './clock.ts';

/** Why re-timing must leave a stop where it is. `to-book`: it needs a booking nobody has confirmed yet. */
export type FixedReason = 'locked' | 'blocked' | 'booked' | 'to-book' | 'transport' | 'logistics';

export function fixedReason(activity: Activity, booked: ReadonlySet<string>): FixedReason | undefined {
  if (booked.has(activity.id)) return 'booked';
  if (activity.isLocked) return 'locked';
  if (activity.type === 'blocked') return 'blocked';
  if (activity.bookingRequired) return 'to-book';
  if (activity.type === 'transport') return 'transport';
  if (activity.type === 'logistics') return 'logistics';
  return undefined;
}

/** Whether a stop has to stay on its day. With a booking nobody has made yet, that is the traveler's call. */
export const staysOnDay = (reason: FixedReason | undefined): boolean =>
  reason !== undefined && reason !== 'to-book';

export type StopStatus = 'done' | 'current' | 'earlier' | 'upcoming';

export interface DayStop {
  activity: Activity;
  /** Position in the day's list. */
  index: number;
  /** Minutes on the day's timeline; a 00:30 bar after dinner starts at 1470. */
  start: number;
  end: number;
  status: StopStatus;
  fixed: FixedReason | undefined;
}

export function dayStops(
  day: DayPlan,
  nowMin: number,
  done: ReadonlySet<string>,
  booked: ReadonlySet<string> = new Set(),
): DayStop[] {
  const starts = timelineStarts(day.activities);
  return day.activities.map((activity, index) => {
    const start = starts[index] ?? 0;
    const end = start + activity.durationMinutes;
    const status: StopStatus = done.has(activity.id)
      ? 'done'
      : nowMin >= end
        ? 'earlier'
        : nowMin >= start
          ? 'current'
          : 'upcoming';
    return { activity, index, start, end, status, fixed: fixedReason(activity, booked) };
  });
}

export interface NowAndNext {
  /** The stop whose time it is; of several, the one that started last. */
  current: DayStop | undefined;
  /** The first stop that has not started and is not done. */
  next: DayStop | undefined;
}

export function nowAndNext(stops: readonly DayStop[]): NowAndNext {
  const byStart = [...stops].sort((a, b) => a.start - b.start);
  return {
    current: byStart.filter((s) => s.status === 'current').at(-1),
    next: byStart.find((s) => s.status === 'upcoming'),
  };
}

export type TodayView =
  | { phase: 'empty' }
  | { phase: 'before'; start: string; end: string; daysUntil: number }
  | {
      phase: 'during';
      start: string;
      end: string;
      /** Undefined when no day of the trip falls on this date. */
      day: DayPlan | undefined;
      /** The calendar date of the plan on screen. */
      date: string;
      /** Now, on that day's timeline: past 1440 while last night is still going. */
      nowMin: number;
      carriedOver: boolean;
    }
  | { phase: 'after'; start: string; end: string };

/** Whether that day still has something running (or to come) after midnight, at this time of night. */
function stillOn(day: DayPlan, minutes: number, done: ReadonlySet<string>): boolean {
  return dayStops(day, MINUTES_PER_DAY + minutes, done).some(
    (stop) => stop.status === 'current' || stop.status === 'upcoming',
  );
}

export function todayView(itinerary: Itinerary, clock: TripClock, done: ReadonlySet<string>): TodayView {
  const range = tripDateRange(itinerary);
  if (!range) return { phase: 'empty' };

  const previousDate = addDays(clock.date, -1);
  const previous = dayForDate(itinerary, previousDate);
  if (previous && stillOn(previous, clock.minutes, done)) {
    return {
      phase: 'during',
      ...range,
      day: previous,
      date: previousDate,
      nowMin: MINUTES_PER_DAY + clock.minutes,
      carriedOver: true,
    };
  }
  if (clock.date < range.start) {
    return { phase: 'before', ...range, daysUntil: diffDays(clock.date, range.start) };
  }
  if (clock.date > range.end) return { phase: 'after', ...range };
  return {
    phase: 'during',
    ...range,
    day: dayForDate(itinerary, clock.date),
    date: clock.date,
    nowMin: clock.minutes,
    carriedOver: false,
  };
}

/** The day after `dayNumber` in the trip, if there is one. */
export function followingDay(itinerary: Itinerary, dayNumber: number): DayPlan | undefined {
  return [...itinerary.days].sort((a, b) => a.dayNumber - b.dayNumber).find((d) => d.dayNumber > dayNumber);
}
