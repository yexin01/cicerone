import { formatDate, formatTime, MINUTES_PER_DAY } from '../../../shared/engine/time.ts';
import { formatDuration } from '../../../shared/format.ts';
import type { TransportOption } from '../../../shared/schemas.ts';
import type { FixedReason } from './dayModel.ts';
import type { TimeChange } from './replan.ts';

const listed = (changes: readonly TimeChange[]) =>
  changes.map((c) => `${c.title} ${c.before} to ${c.after}`).join(', ');

/** What else moves on a day that receives stops, said before anything is changed. */
export const shiftText = (date: string, changes: readonly TimeChange[]): string =>
  `To make room, this also moves on ${formatDate(date)}: ${listed(changes)}.`;

/** The same for a change already made to today. */
export const movedText = (changes: readonly TimeChange[]): string | undefined =>
  changes.length > 0 ? `To make room, this also moved: ${listed(changes)}.` : undefined;

/** Why a stop keeps its time. A journey or a check-in needs no reason. */
export function heldText(reason: FixedReason | undefined): string {
  if (reason === 'locked') return 'Locked · stays';
  if (reason === 'blocked') return 'Blocked · stays';
  if (reason === 'to-book') return 'Booking needed · stays';
  return reason === 'booked' ? 'Booked · stays' : 'Stays';
}

/** `HH:MM` for a minute of a day's timeline, including the small hours after it. */
export function clockText(minute: number): string {
  return formatTime(((minute % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY);
}

/** "in 25 min", "now", "10 min ago". */
export function relativeText(minutes: number): string {
  if (minutes === 0) return 'now';
  if (minutes > 0) {
    if (minutes >= 2 * MINUTES_PER_DAY) return `in ${Math.floor(minutes / MINUTES_PER_DAY)} days`;
    return `in ${formatDuration(minutes)}`;
  }
  return `${formatDuration(-minutes)} ago`;
}

export const MODE_TEXT: Record<TransportOption['mode'], string> = {
  walk: 'walk',
  transit: 'by public transport',
  drive: 'by car',
  taxi: 'by taxi',
  bicycle: 'by bike',
  other: 'journey',
};
