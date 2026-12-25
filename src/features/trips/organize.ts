/** Grouping, searching and sorting the list of trips. "Today" is always the destination's today. */

import { diffDays, isValidDate } from '../../../shared/engine/time.ts';
import type { TripListEntry } from '../../lib/stores/trips.ts';
import { tripName } from '../../lib/trip/labels.ts';
import { destinationNow, isTripHappeningToday, tripDateRange } from '../../lib/trip/selectors.ts';

export type Phase = 'ongoing' | 'upcoming' | 'past';
export type Sort = 'date' | 'edited' | 'name';

export const PHASES: ReadonlyArray<{ id: Phase; title: string }> = [
  { id: 'ongoing', title: 'Happening now' },
  { id: 'upcoming', title: 'Upcoming' },
  { id: 'past', title: 'Past' },
];

export function phaseOf({ trip }: TripListEntry, now: Date): Phase {
  if (isTripHappeningToday(trip, now)) return 'ongoing';
  const range = tripDateRange(trip);
  return range && destinationNow(trip, now).date > range.end ? 'past' : 'upcoming';
}

/** "Tomorrow", "In 12 days"; `null` when that is not news. */
export function startsIn({ trip }: TripListEntry, now: Date): string | null {
  const range = tripDateRange(trip);
  const today = destinationNow(trip, now).date;
  if (!range || !isValidDate(range.start) || range.start <= today) return null;
  const days = diffDays(today, range.start);
  if (days === 1) return 'Tomorrow';
  return days <= 60 ? `In ${days} days` : null;
}

/** When the plan itself last changed; a restored trip keeps the date it had. */
export const editedAt = ({ trip, meta }: TripListEntry): string => trip.updatedAt ?? meta.updatedAt;

const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

export function search(entries: readonly TripListEntry[], query: string): TripListEntry[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return entries.filter(({ trip }) => {
    const text = fold(`${trip.title} ${trip.destination}`);
    return words.every((word) => text.includes(word));
  });
}

export function sortTrips(entries: readonly TripListEntry[], sort: Sort, phase: Phase): TripListEntry[] {
  const byName = (a: TripListEntry, b: TripListEntry) => tripName(a.trip).localeCompare(tripName(b.trip));
  const byEdited = (a: TripListEntry, b: TripListEntry) => editedAt(b).localeCompare(editedAt(a));
  // soonest first; for past trips, the latest first; trips without dates last
  const byDate = (a: TripListEntry, b: TripListEntry) => {
    const first = tripDateRange(a.trip);
    const second = tripDateRange(b.trip);
    if (!first || !second) return Number(!first) - Number(!second) || byEdited(a, b);
    const order =
      phase === 'past' ? second.end.localeCompare(first.end) : first.start.localeCompare(second.start);
    return order || byEdited(a, b);
  };
  return [...entries].sort(sort === 'name' ? byName : sort === 'edited' ? byEdited : byDate);
}

/** "Edited 3 hours ago". */
export function editedLabel(updatedAt: string, now: Date, locale?: string): string | null {
  const then = new Date(updatedAt);
  if (Number.isNaN(then.getTime())) return null;
  const minutes = Math.floor((now.getTime() - then.getTime()) / 60_000);
  if (minutes < 1) return 'Edited just now';
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (minutes < 60) return `Edited ${relative.format(-minutes, 'minute')}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Edited ${relative.format(-hours, 'hour')}`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `Edited ${relative.format(-days, 'day')}`;
  return `Edited ${then.toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' })}`;
}
