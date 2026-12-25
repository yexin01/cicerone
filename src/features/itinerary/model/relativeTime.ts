const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
];

const formatter = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

/** "3 hours ago", "yesterday", "just now"; `null` for a stamp that cannot be read. */
export function relativeTime(iso: string | undefined, now: Date = new Date()): string | null {
  const then = iso === undefined ? Number.NaN : Date.parse(iso);
  if (Number.isNaN(then)) return null;
  // A device clock a little behind the server must not say "in 2 minutes".
  const seconds = Math.min(0, Math.round((then - now.getTime()) / 1000));
  for (const [unit, size] of UNITS) {
    if (-seconds >= size) {
      return formatter.format(Math.round(seconds / size), unit);
    }
  }
  return 'just now';
}
