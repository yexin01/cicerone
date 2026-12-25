/**
 * Opening hours in the Google Places shape (`day` 0 = Sunday, periods may run past midnight).
 *
 * A missing `OpeningHours` object means "unknown"; an empty `periods` array means "never open".
 */

import { dateTimeFormat } from '../intl.ts';
import type { OpeningHours } from '../schemas.ts';
import { MINUTES_PER_DAY, addDays, dayOfWeek, formatTime, isValidDate } from './time.ts';

const MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY;

export interface MinuteInterval {
  startMin: number;
  endMin: number;
}

export interface OpenCheck {
  status: 'open' | 'closed' | 'partial' | 'unknown';
  /** open/partial: start of the current opening. closed: next opening later that day. */
  opensAtMin?: number;
  /**
   * open/partial: when the current opening ends (above 1440 = after midnight).
   * closed: the last closing earlier that day.
   */
  closesAtMin?: number;
}

export function isAlwaysOpen(hours: OpeningHours): boolean {
  return hours.periods.some((p) => !p.close && p.open.day === 0 && p.open.hour === 0 && p.open.minute === 0);
}

const weekMinute = (point: { day: number; hour: number; minute: number }) =>
  point.day * MINUTES_PER_DAY + point.hour * 60 + point.minute;

/** Periods as `[start, end)` in minutes since Sunday 00:00; `end` may exceed one week. */
function weeklyPeriods(hours: OpeningHours): Array<{ start: number; end: number }> {
  return hours.periods.map((period) => {
    const start = weekMinute(period.open);
    // A stray period without `close` is read as open until the end of that day.
    if (!period.close) return { start, end: (period.open.day + 1) * MINUTES_PER_DAY };
    let end = weekMinute(period.close);
    if (end === start) end += MINUTES_PER_DAY;
    else if (end < start) end += MINUTES_PER_WEEK;
    return { start, end };
  });
}

function mergeIntervals(intervals: MinuteInterval[]): MinuteInterval[] {
  const sorted = [...intervals].sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  const merged: MinuteInterval[] = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval.startMin <= last.endMin) last.endMin = Math.max(last.endMin, interval.endMin);
    else merged.push({ ...interval });
  }
  return merged;
}

/**
 * When the place is open during that calendar day, clipped to 0..1440. Includes the tail of an
 * opening that started the previous day.
 */
export function openIntervalsForDate(hours: OpeningHours, date: string): MinuteInterval[] {
  if (isAlwaysOpen(hours)) return [{ startMin: 0, endMin: MINUTES_PER_DAY }];
  const dayStart = dayOfWeek(date) * MINUTES_PER_DAY;
  const intervals: MinuteInterval[] = [];
  for (const { start, end } of weeklyPeriods(hours)) {
    // The week is a circle: a Saturday night opening reaches into Sunday.
    for (const shift of [-MINUTES_PER_WEEK, 0, MINUTES_PER_WEEK]) {
      const startMin = Math.max(0, start + shift - dayStart);
      const endMin = Math.min(MINUTES_PER_DAY, end + shift - dayStart);
      if (endMin > startMin) intervals.push({ startMin, endMin });
    }
  }
  return mergeIntervals(intervals);
}

/** Whether a visit of `durationMin` starting at `startMin` on `date` fits the opening hours. */
export function checkOpen(
  hours: OpeningHours | undefined,
  date: string,
  startMin: number,
  durationMin: number,
): OpenCheck {
  if (!hours || !isValidDate(date) || !Number.isFinite(startMin)) return { status: 'unknown' };
  if (isAlwaysOpen(hours)) return { status: 'open' };

  const today = openIntervalsForDate(hours, date);
  const tomorrow = openIntervalsForDate(hours, addDays(date, 1)).map((i) => ({
    startMin: i.startMin + MINUTES_PER_DAY,
    endMin: i.endMin + MINUTES_PER_DAY,
  }));
  const intervals = mergeIntervals([...today, ...tomorrow]);
  const current = intervals.find((i) => i.startMin <= startMin && startMin < i.endMin);

  if (!current) {
    const result: OpenCheck = { status: 'closed' };
    const next = today.find((i) => i.startMin > startMin);
    if (next) result.opensAtMin = next.startMin;
    const previous = today.filter((i) => i.endMin <= startMin).pop();
    if (previous) result.closesAtMin = previous.endMin;
    return result;
  }

  const fits = startMin + Math.max(0, durationMin) <= current.endMin;
  const result: OpenCheck = { status: fits ? 'open' : 'partial', opensAtMin: current.startMin };
  // An opening that lasts through all of tomorrow has no meaningful closing time here.
  if (current.endMin < 2 * MINUTES_PER_DAY) result.closesAtMin = current.endMin;
  return result;
}

function clockLabel(minutes: number, locale: string | undefined): string {
  const wrapped = minutes % MINUTES_PER_DAY;
  if (!locale) return formatTime(wrapped);
  try {
    return dateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(
      new Date(wrapped * 60_000),
    );
  } catch {
    return formatTime(wrapped);
  }
}

/**
 * "09:00-13:00, 15:00-19:00", "Open 24 hours" or "Closed". Openings are listed on the day they
 * start, so a bar reads "18:00-02:00"; the small hours left over from the previous evening are not
 * listed separately. Passing a locale formats the clock times for it.
 */
export function describeHoursForDate(hours: OpeningHours | undefined, date: string, locale?: string): string {
  if (!hours || !isValidDate(date)) return 'Hours unknown';
  const calendar = openIntervalsForDate(hours, date);
  const [only] = calendar;
  if (calendar.length === 1 && only && only.startMin === 0 && only.endMin === MINUTES_PER_DAY)
    return 'Open 24 hours';

  const dayStart = dayOfWeek(date) * MINUTES_PER_DAY;
  const listed: MinuteInterval[] = [];
  for (const { start, end } of weeklyPeriods(hours)) {
    for (const shift of [-MINUTES_PER_WEEK, 0, MINUTES_PER_WEEK]) {
      const startMin = start + shift - dayStart;
      const endMin = end + shift - dayStart;
      if (startMin >= 0 && startMin < MINUTES_PER_DAY) listed.push({ startMin, endMin });
      // A very long overnight opening still matters to someone planning that morning.
      else if (startMin < 0 && endMin > 6 * 60) listed.push({ startMin: 0, endMin });
    }
  }
  if (listed.length === 0) return 'Closed';
  return mergeIntervals(listed)
    .map((i) => `${clockLabel(i.startMin, locale)}-${clockLabel(i.endMin, locale)}`)
    .join(', ');
}

/**
 * The first minute at or after `afterMin` on that date when the place is open (`afterMin` itself if
 * it is already open), or `null` if it does not open again that day.
 */
export function nextOpeningOnDate(hours: OpeningHours, date: string, afterMin: number): number | null {
  for (const interval of openIntervalsForDate(hours, date)) {
    if (interval.endMin > afterMin) return Math.max(interval.startMin, afterMin);
  }
  return null;
}
