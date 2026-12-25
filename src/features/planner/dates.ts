/** Calendar arithmetic of the planner, on plain `YYYY-MM-DD` strings so no time zone can shift a day. */

import { addDays, dayOfWeek, formatDate, isValidDate } from '../../../shared/engine/time.ts';

const SATURDAY = 6;

export const isMonth = (value: string): boolean => /^\d{4}-(0[1-9]|1[0-2])$/.test(value);

export const monthOf = (date: string): string => date.slice(0, 7);

function nextMonth(month: string): string {
  const year = Number(month.slice(0, 4));
  const number = Number(month.slice(5, 7));
  return number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, '0')}`;
}

/** The month of `today` and the eleven after it. */
export function upcomingMonths(today: string, count = 12): string[] {
  const months = [monthOf(today)];
  while (months.length < count) months.push(nextMonth(months[months.length - 1]!));
  return months;
}

export const formatMonth = (month: string, locale?: string): string =>
  formatDate(`${month}-01`, locale, { month: 'long', year: 'numeric' });

/**
 * The first day to plan when only the month is known: a Saturday from its second week on, and at
 * least a week away. `null` for a month that is over.
 */
export function flexibleStart(month: string, today: string): string | null {
  if (!isMonth(month)) return null;
  const last = addDays(`${nextMonth(month)}-01`, -1);
  const tomorrow = addDays(today, 1);
  if (last < tomorrow) return null;
  const secondWeek = `${month}-08`;
  const inAWeek = addDays(today, 7);
  const saturdays: string[] = [];
  for (let day = `${month}-01`; day <= last; day = addDays(day, 1)) {
    if (dayOfWeek(day) === SATURDAY) saturdays.push(day);
  }
  return (
    saturdays.find((day) => day >= secondWeek && day >= inAWeek) ??
    saturdays.find((day) => day >= tomorrow) ??
    tomorrow
  );
}

/** "Sat, Jun 12 – Fri, Jun 18, 2027", or one date for a single day. */
export function formatStay(start: string, days: number, locale?: string): string {
  if (!isValidDate(start)) return '';
  const short: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' };
  const full: Intl.DateTimeFormatOptions = { ...short, year: 'numeric' };
  if (days <= 1) return formatDate(start, locale, full);
  const end = addDays(start, days - 1);
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  return `${formatDate(start, locale, sameYear ? short : full)} – ${formatDate(end, locale, full)}`;
}
