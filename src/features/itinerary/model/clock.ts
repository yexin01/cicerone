/** Clock times on a day's timeline, where a stop after midnight counts past 24:00. */

import { timelineStarts } from '../../../../shared/engine/schedule.ts';
import { MINUTES_PER_DAY, formatTime } from '../../../../shared/engine/time.ts';
import type { Activity } from '../../../../shared/schemas.ts';

export const clock = (minutes: number): string =>
  formatTime(((minutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY);

export interface Span {
  /** Minutes on the day's timeline; above 1440 means the small hours of the next day. */
  start: number;
  end: number;
}

/** Aligned with the list. `null` for a stop without a readable time. */
export function daySpans(activities: ReadonlyArray<Activity>): Array<Span | null> {
  const starts = timelineStarts(activities);
  return activities.map((activity, i) => {
    const start = starts[i] ?? null;
    return start === null ? null : { start, end: start + activity.durationMinutes };
  });
}

export interface ClockRange {
  from: string;
  to: string;
  /** The stop starts on the calendar day after the one it is listed under. */
  startsNextDay: boolean;
  /** It ends on a later calendar day than it starts. */
  endsNextDay: boolean;
}

export function clockRange(span: Span): ClockRange {
  const startsNextDay = span.start >= MINUTES_PER_DAY;
  return {
    from: clock(span.start),
    to: clock(span.end),
    startsNextDay,
    // Ending exactly at midnight still belongs to the evening.
    endsNextDay: !startsNextDay && span.end > MINUTES_PER_DAY,
  };
}
