import type { StatusTone } from '../../components/ui/index.ts';
import type { ActivityCheckDetails } from '../../lib/trip/hydrate.ts';
import { checkOpen } from '../../../shared/engine/hours.ts';
import { formatTime, tryParseTime } from '../../../shared/engine/time.ts';
import type { OpeningHours } from '../../../shared/schemas.ts';

/** Whether the planned visit fits the opening hours, or nothing when nobody knows. */
export function visitStatus(
  hours: OpeningHours | undefined,
  date: string,
  time: string,
  durationMinutes: number,
  check: ActivityCheckDetails | undefined,
): { tone: StatusTone; text: string } | null {
  const start = tryParseTime(time);
  const result = start === null ? undefined : checkOpen(hours, date, start, durationMinutes);
  if (result && result.status !== 'unknown') {
    if (result.status === 'open') return { tone: 'success', text: 'Open for your visit' };
    if (result.status === 'closed') {
      const opens = result.opensAtMin;
      const later = opens === undefined ? '' : `, opens ${formatTime(opens)}`;
      return { tone: 'danger', text: `Closed at ${time}${later}` };
    }
    const closes = result.closesAtMin;
    return {
      tone: 'warning',
      text:
        closes === undefined ? 'Closes during your visit' : `Closes ${formatTime(closes)}, during your visit`,
    };
  }
  // No hours at hand: what the last check of the trip found.
  if (check?.openAtScheduledTime === undefined) return null;
  return check.openAtScheduledTime
    ? { tone: 'success', text: 'Open at your planned time' }
    : { tone: 'danger', text: 'Closed at your planned time' };
}
