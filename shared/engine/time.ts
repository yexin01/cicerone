/**
 * Wall-clock and calendar arithmetic.
 *
 * Times are `HH:MM` and dates `YYYY-MM-DD` in the destination's local calendar. Nothing here ever
 * depends on the time zone of the machine running the code, except where a caller omits an explicit
 * zone in `todayInTimeZone` / `nowTimeInTimeZone`.
 */

import { dateTimeFormat } from '../intl.ts';

export const MINUTES_PER_DAY = 1440;
/** Largest minute of day that `HH:MM` can express (23:59). */
export const LAST_MINUTE = MINUTES_PER_DAY - 1;

const MS_PER_DAY = 86_400_000;
const STRICT_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const STRICT_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function tryParseTime(value: string | null | undefined): number | null {
  if (typeof value !== 'string') return null;
  const match = STRICT_TIME.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** Minutes since midnight. Throws `RangeError` unless the input is exactly `HH:MM` (24h). */
export function parseTime(hhmm: string): number {
  const minutes = tryParseTime(hhmm);
  if (minutes === null) throw new RangeError(`Invalid time "${String(hhmm)}", expected HH:MM`);
  return minutes;
}

/** `HH:MM`, clamped to 00:00..23:59. Non-finite input becomes 00:00. */
export function formatTime(minutes: number): string {
  const safe = Number.isFinite(minutes) ? Math.min(LAST_MINUTE, Math.max(0, Math.round(minutes))) : 0;
  const hours = Math.floor(safe / 60);
  return `${String(hours).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
}

/**
 * Turns user or model written times ("9am", "9:30 PM", "21.30", "2130", "noon") into `HH:MM`.
 * A bare number such as "9" is ambiguous and yields `null`.
 */
export function normalizeTime(loose: string): string | null {
  if (typeof loose !== 'string') return null;
  const text = loose.trim().toLowerCase().replace(/\s+/g, ' ');
  if (text === '') return null;
  if (text === 'noon' || text === 'midday' || text === '12 noon') return '12:00';
  if (text === 'midnight' || text === '12 midnight') return '00:00';

  const match = /^(\d{1,2})(?:[:.h](\d{2})(?::\d{2})?|(\d{2}))? ?(h)? ?(a\.?m\.?|p\.?m\.?)?$/.exec(text);
  if (!match) return null;
  const [, hourText, separated, compact, hourSuffix, meridiem] = match;
  const minuteText = separated ?? compact;
  if (minuteText === undefined && !hourSuffix && !meridiem) return null;

  let hour = Number(hourText);
  const minute = Number(minuteText ?? '0');
  if (minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem.startsWith('p') ? 12 : 0);
  } else if (hour === 24 && minute === 0) {
    // the end of one day is the start of the next
    hour = 0;
  } else if (hour > 23) {
    return null;
  }
  return formatTime(hour * 60 + minute);
}

export function addMinutesToTime(hhmm: string, delta: number): string {
  return formatTime(parseTime(hhmm) + delta);
}

/** Smallest multiple of `step` that is >= `min`. A step of 0 or less leaves the value unchanged. */
export function roundUpMinutes(min: number, step: number): number {
  if (!(step > 0)) return min;
  return Math.ceil(min / step) * step;
}

/* ------------------------------------------------------------------ */
/* Calendar dates                                                      */
/* ------------------------------------------------------------------ */

function utcMillis(year: number, month: number, day: number): number {
  const date = new Date(0);
  // setUTCFullYear keeps years below 100 literal, unlike Date.UTC.
  date.setUTCFullYear(year, month - 1, day);
  return date.getTime();
}

function dateMillis(date: string): number | null {
  if (typeof date !== 'string') return null;
  const match = STRICT_DATE.exec(date);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const millis = utcMillis(year, month, day);
  const check = new Date(millis);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day)
    return null;
  return millis;
}

function requireDateMillis(date: string): number {
  const millis = dateMillis(date);
  if (millis === null) throw new RangeError(`Invalid date "${String(date)}", expected YYYY-MM-DD`);
  return millis;
}

function isoDate(millis: number): string {
  const date = new Date(millis);
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

export function isValidDate(value: string): boolean {
  return dateMillis(value) !== null;
}

export function addDays(date: string, days: number): string {
  return isoDate(requireDateMillis(date) + Math.round(days) * MS_PER_DAY);
}

/** Whole days from `a` to `b` (`b - a`). */
export function diffDays(a: string, b: string): number {
  return Math.round((requireDateMillis(b) - requireDateMillis(a)) / MS_PER_DAY);
}

/** 0 = Sunday ... 6 = Saturday, matching the Google Places convention. */
export function dayOfWeek(date: string): 0 | 1 | 2 | 3 | 4 | 5 | 6 {
  return new Date(requireDateMillis(date)).getUTCDay() as 0 | 1 | 2 | 3 | 4 | 5 | 6;
}

/**
 * Formats a calendar date for display. Formatting happens in UTC so the calendar day can never shift.
 * Invalid input is returned unchanged.
 */
export function formatDate(date: string, locale?: string, opts?: Intl.DateTimeFormatOptions): string {
  const millis = dateMillis(date);
  if (millis === null) return date;
  const options: Intl.DateTimeFormatOptions = {
    ...(opts ?? { weekday: 'short', month: 'short', day: 'numeric' }),
    timeZone: 'UTC',
  };
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = dateTimeFormat(locale, options);
  } catch {
    formatter = dateTimeFormat(undefined, options);
  }
  return formatter.format(new Date(millis));
}

/** `days` consecutive dates starting at `start` (empty when `days` < 1). */
export function dateRange(start: string, days: number): string[] {
  const first = requireDateMillis(start);
  const count = Number.isFinite(days) ? Math.max(0, Math.floor(days)) : 0;
  return Array.from({ length: count }, (_, i) => isoDate(first + i * MS_PER_DAY));
}

/* ------------------------------------------------------------------ */
/* Time zones                                                          */
/* ------------------------------------------------------------------ */

const zoneFormatters = new Map<string, Intl.DateTimeFormat>();
/** More than there are zones: ids come from requests too, in any mix of capitals. */
const MAX_FORMATTERS = 700;

function zoneFormatter(timeZone: string | undefined): Intl.DateTimeFormat {
  const key = timeZone ?? '';
  let formatter = zoneFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      ...(timeZone ? { timeZone } : {}),
      calendar: 'gregory',
      numberingSystem: 'latn',
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    if (zoneFormatters.size >= MAX_FORMATTERS) zoneFormatters.clear();
    zoneFormatters.set(key, formatter);
  }
  return formatter;
}

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function wallClock(instant: number, timeZone: string | undefined): WallClock {
  const clock: WallClock = { year: 1970, month: 1, day: 1, hour: 0, minute: 0, second: 0 };
  for (const part of zoneFormatter(timeZone).formatToParts(new Date(instant))) {
    if (part.type in clock) clock[part.type as keyof WallClock] = Number(part.value);
  }
  return clock;
}

/** Unknown zone ids fall back to the runtime's own zone rather than breaking a screen. */
function safeWallClock(now: Date, timeZone: string | undefined): WallClock {
  try {
    return wallClock(now.getTime(), timeZone);
  } catch {
    return wallClock(now.getTime(), undefined);
  }
}

export function todayInTimeZone(timeZone?: string, now: Date = new Date()): string {
  const { year, month, day } = safeWallClock(now, timeZone);
  return isoDate(utcMillis(year, month, day));
}

export function nowTimeInTimeZone(timeZone?: string, now: Date = new Date()): string {
  const { hour, minute } = safeWallClock(now, timeZone);
  return formatTime(hour * 60 + minute);
}

/** Offset (local minus UTC) of `timeZone` at `instant`, in milliseconds. */
function zoneOffset(instant: number, timeZone: string): number {
  const c = wallClock(instant, timeZone);
  const local = utcMillis(c.year, c.month, c.day) + ((c.hour * 60 + c.minute) * 60 + c.second) * 1000;
  return local - Math.floor(instant / 1000) * 1000;
}

/**
 * The instant at which the clocks of `timeZone` show `date` `time`.
 *
 * DST edge cases follow the "compatible" rule (same as Temporal and RFC 5545):
 * - a time that happens twice (clocks go back) resolves to the first occurrence;
 * - a time that does not exist (clocks jump forward) is shifted forward by the size of the jump,
 *   so 02:30 on the spring-forward night in Rome becomes 03:30.
 *
 * Throws `RangeError` for invalid dates, times or zone ids.
 */
export function zonedDateTimeToUtc(date: string, time: string, timeZone: string): Date {
  const naive = requireDateMillis(date) + parseTime(time) * 60_000;
  // Probing a day either side brackets any transition near the requested moment.
  const before = zoneOffset(naive - MS_PER_DAY, timeZone);
  const after = zoneOffset(naive + MS_PER_DAY, timeZone);
  const matches = [naive - before, naive - after].filter((t) => t + zoneOffset(t, timeZone) === naive);
  return new Date(matches.length > 0 ? Math.min(...matches) : naive - before);
}
