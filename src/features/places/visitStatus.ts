import type { StatusTone } from '../../components/ui/index.ts';
import type { ActivityCheckDetails } from '../../lib/trip/hydrate.ts';
import { checkOpen } from '../../../shared/engine/hours.ts';
import { MINUTES_PER_DAY, formatTime } from '../../../shared/engine/time.ts';
import type { OpeningHours } from '../../../shared/schemas.ts';

/** A minute of a day's timeline as a clock time; past midnight it starts over. */
export const clockTime = (minutes: number): string => formatTime(minutes % MINUTES_PER_DAY);

/**
 * Whether the planned visit fits the opening hours, or nothing when nobody knows. `startMin` counts
 * from the midnight that begins `date`, so a stop after the following midnight is past 24:00.
 */
export function visitStatus(
  hours: OpeningHours | undefined,
  date: string,
  startMin: number | null,
  durationMinutes: number,
  check: ActivityCheckDetails | undefined,
): { tone: StatusTone; text: string } | null {
  const result = startMin === null ? undefined : checkOpen(hours, date, startMin, durationMinutes);
  if (result && result.status !== 'unknown') {
    if (result.status === 'open') return { tone: 'success', text: 'Open for your visit' };
    if (result.status === 'closed') {
      const opens = result.opensAtMin;
      const later = opens === undefined ? '' : `, opens ${clockTime(opens)}`;
      return { tone: 'danger', text: `Closed at ${clockTime(startMin ?? 0)}${later}` };
    }
    const closes = result.closesAtMin;
    return {
      tone: 'warning',
      text:
        closes === undefined ? 'Closes during your visit' : `Closes ${clockTime(closes)}, during your visit`,
    };
  }
  // No hours at hand: what the last check of the trip found.
  if (check?.openAtScheduledTime === undefined) return null;
  return check.openAtScheduledTime
    ? { tone: 'success', text: 'Open at your planned time' }
    : { tone: 'danger', text: 'Closed at your planned time' };
}
