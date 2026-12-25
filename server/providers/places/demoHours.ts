/** Opening hours for demo data. Real pipelines use the shared engine. */
import type { OpeningHours } from '../../../shared/schemas.ts';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MINUTES_PER_DAY = 24 * 60;

const clock = (hour: number, minute: number) =>
  `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

/** `spec` is `always` or ranges such as `12:00-15:00,19:00-23:00`; a range may end after midnight. */
export function weeklyHours(spec: string, closedDays: readonly number[] = []): OpeningHours {
  if (spec === 'always') {
    return {
      periods: [{ open: { day: 0, hour: 0, minute: 0 } }],
      weekdayDescriptions: [1, 2, 3, 4, 5, 6, 0].map((day) => `${DAY_NAMES[day]}: Open 24 hours`),
    };
  }
  const ranges = spec.split(',').map((range) => {
    const [from = '', to = ''] = range.split('-');
    const [openHour = 0, openMinute = 0] = from.split(':').map(Number);
    const [closeHour = 0, closeMinute = 0] = to.split(':').map(Number);
    return { openHour, openMinute, closeHour: closeHour % 24, closeMinute };
  });

  const periods: OpeningHours['periods'] = [];
  const weekdayDescriptions: string[] = [];
  for (const day of [1, 2, 3, 4, 5, 6, 0]) {
    if (closedDays.includes(day)) {
      weekdayDescriptions.push(`${DAY_NAMES[day]}: Closed`);
      continue;
    }
    for (const r of ranges) {
      const overnight = r.closeHour * 60 + r.closeMinute <= r.openHour * 60 + r.openMinute;
      periods.push({
        open: { day, hour: r.openHour, minute: r.openMinute },
        close: { day: overnight ? (day + 1) % 7 : day, hour: r.closeHour, minute: r.closeMinute },
      });
    }
    const text = ranges.map(
      (r) => `${clock(r.openHour, r.openMinute)} – ${clock(r.closeHour, r.closeMinute)}`,
    );
    weekdayDescriptions.push(`${DAY_NAMES[day]}: ${text.join(', ')}`);
  }
  return { periods, weekdayDescriptions };
}

export function isOpenAt(hours: OpeningHours, day: number, minutes: number): boolean {
  const week = 7 * MINUTES_PER_DAY;
  const at = day * MINUTES_PER_DAY + minutes;
  return hours.periods.some(({ open, close }) => {
    if (!close) return true;
    const from = open.day * MINUTES_PER_DAY + open.hour * 60 + open.minute;
    let to = close.day * MINUTES_PER_DAY + close.hour * 60 + close.minute;
    if (to <= from) to += week;
    return (at >= from && at < to) || (at + week >= from && at + week < to);
  });
}

/** Short label such as `Tue 09:00-19:00`, `Mon closed` or `Sat open 24 hours`. */
export function hoursForDay(hours: OpeningHours, day: number): string {
  const name = (DAY_NAMES[day] ?? '').slice(0, 3);
  if (hours.periods.some((p) => !p.close)) return `${name} open 24 hours`;
  const ranges = hours.periods
    .filter((p) => p.open.day === day)
    .map((p) => `${clock(p.open.hour, p.open.minute)}-${clock(p.close?.hour ?? 0, p.close?.minute ?? 0)}`);
  return ranges.length > 0 ? `${name} ${ranges.join(', ')}` : `${name} closed`;
}

/** Weekday (0 = Sunday) and minutes after midnight of an instant in a time zone. */
export function localDayAndMinutes(instant: Date, timeZone: string): { day: number; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    day: DAY_NAMES.indexOf(part('weekday')),
    minutes: Number(part('hour')) * 60 + Number(part('minute')),
  };
}
