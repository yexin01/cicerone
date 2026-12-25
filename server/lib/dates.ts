/** Calendar arithmetic on `YYYY-MM-DD` strings, in UTC so that no local time zone leaks in. */

const DAY_MS = 86_400_000;

function toUtc(date: string): number {
  const [year = Number.NaN, month = Number.NaN, day = Number.NaN] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

/** False for well-formed strings that are not real dates, such as `2027-02-30`. */
export function isValidDate(date: string): boolean {
  const time = toUtc(date);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === date;
}

export function addDays(date: string, days: number): string {
  return new Date(toUtc(date) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from `start` to `end`; negative when `end` comes first. */
export function daysBetween(start: string, end: string): number {
  return Math.round((toUtc(end) - toUtc(start)) / DAY_MS);
}

/** 0 = Sunday ... 6 = Saturday, matching `OpeningHours`. */
export function weekdayOf(date: string): number {
  return new Date(toUtc(date)).getUTCDay();
}
