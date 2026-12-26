/** What a suggested change would do to the timeline, stop by stop. */

import type { ItineraryDiff } from '../../../../shared/engine/ops.ts';
import type { Activity, DayPlan, Itinerary } from '../../../../shared/schemas.ts';
import { clockRange, daySpans } from './clock.ts';
import { locate } from './drag.ts';

export interface Mark {
  kind: 'added' | 'removed' | 'moved' | 'retimed' | 'changed';
  label: string;
}

export interface PreviewMarks {
  /** By activity id. */
  marks: Record<string, Mark[]>;
  /** Stops that would go, listed where they are now. By day number, after the stop named. */
  ghosts: Record<number, Array<{ activity: Activity; after: string | null }>>;
  changedDays: number[];
}

function timeOf(trip: Itinerary, id: string): string | null {
  const found = locate(trip, id);
  const span = found && daySpans(found.day.activities)[found.index];
  if (!span) return null;
  const { from, to } = clockRange(span);
  return `${from}–${to}`;
}

/** The days as they would be, and those that would go: emptied, their stops are the ghosts there. */
export const previewedDays = (current: Itinerary, next: Itinerary): DayPlan[] => [
  ...next.days,
  ...current.days
    .filter((day) => day.activities.length > 0 && !next.days.some((d) => d.dayNumber === day.dayNumber))
    .map((day) => ({ ...day, activities: [] })),
];

export function previewMarks(current: Itinerary, next: Itinerary, diff: ItineraryDiff): PreviewMarks {
  const marks: PreviewMarks['marks'] = {};
  const ghosts: PreviewMarks['ghosts'] = {};
  const changed = new Set<number>();
  const mark = (id: string, entry: Mark) => {
    (marks[id] ??= []).push(entry);
    const found = locate(next, id);
    if (found) changed.add(found.day.dayNumber);
  };

  for (const id of diff.added) mark(id, { kind: 'added', label: 'Added' });
  for (const id of diff.moved) {
    const before = locate(current, id);
    const after = locate(next, id);
    const otherDay = before && after && before.day.dayNumber !== after.day.dayNumber;
    if (before && otherDay) changed.add(before.day.dayNumber);
    // A swapped venue may land elsewhere in the day: saying what it replaces is enough.
    if (!otherDay && diff.replaced.includes(id)) continue;
    mark(id, { kind: 'moved', label: otherDay ? `Moved from day ${before.day.dayNumber}` : 'Moved' });
  }
  for (const id of diff.retimed) {
    const was = timeOf(current, id);
    mark(id, { kind: 'retimed', label: was ? `New time, was ${was}` : 'New time' });
  }
  for (const id of diff.replaced) {
    const was = locate(current, id)?.activity.title;
    const is = locate(next, id)?.activity.title;
    mark(id, { kind: 'changed', label: was && was !== is ? `Replaces ${was}` : 'Changed place' });
  }

  for (const id of diff.removed) {
    const found = locate(current, id);
    if (!found) continue;
    const { dayNumber } = found.day;
    const stays = next.days.find((d) => d.dayNumber === dayNumber)?.activities ?? [];
    const after =
      found.day.activities
        .slice(0, found.index)
        .reverse()
        .find((a) => stays.some((s) => s.id === a.id))?.id ?? null;
    (ghosts[dayNumber] ??= []).push({ activity: found.activity, after });
    changed.add(dayNumber);
  }

  return { marks, ghosts, changedDays: [...changed].sort((a, b) => a - b) };
}
