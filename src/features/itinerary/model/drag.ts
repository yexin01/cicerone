/**
 * Where a drag may end, and what ending there means. A day of n stops has n + 1 slots: slot i is the
 * gap before stop i, slot n the gap after the last one. Positions are those of the stored list.
 */

import type { Itinerary } from '../../../../shared/schemas.ts';
import type { ItineraryOp } from '../../../../shared/ops.ts';

export type DragSource = { kind: 'stop'; activityId: string } | { kind: 'idea'; key: string };

export type DropTarget =
  | { kind: 'slot'; dayNumber: number; index: number }
  /** A day in the day strip: "somewhere on that day". */
  | { kind: 'day'; dayNumber: number };

export const slotId = (dayNumber: number, index: number) => `slot:${dayNumber}:${index}`;
export const dayTargetId = (dayNumber: number) => `day:${dayNumber}`;
export const stopDragId = (activityId: string) => `stop:${activityId}`;
export const ideaDragId = (key: string) => `idea:${key}`;

export function locate(trip: Itinerary, activityId: string) {
  for (const day of trip.days) {
    const index = day.activities.findIndex((a) => a.id === activityId);
    const activity = day.activities[index];
    if (activity) return { day, index, activity };
  }
  return null;
}

/** The move a drop stands for; `null` when the stop would stay where it is. */
export function stopDrop(trip: Itinerary, activityId: string, target: DropTarget): ItineraryOp | null {
  const from = locate(trip, activityId);
  const day = trip.days.find((d) => d.dayNumber === target.dayNumber);
  if (!from || !day) return null;
  const sameDay = day.dayNumber === from.day.dayNumber;
  if (target.kind === 'day') {
    return sameDay ? null : { op: 'move_activity', activityId, toDayNumber: day.dayNumber };
  }
  // The slot numbers count the dragged stop; the position in the new list does not.
  const toIndex = sameDay && target.index > from.index ? target.index - 1 : target.index;
  if (sameDay && toIndex === from.index) return null;
  return { op: 'move_activity', activityId, toDayNumber: day.dayNumber, toIndex };
}

/** "day 2, before Gelateria": what a screen reader hears while something is held over a target. */
export function describeTarget(trip: Itinerary, target: DropTarget, draggedId?: string): string {
  const day = trip.days.find((d) => d.dayNumber === target.dayNumber);
  if (!day) return 'nowhere';
  if (target.kind === 'day') return `day ${day.dayNumber}`;
  const next = day.activities[target.index];
  const previous = day.activities[target.index - 1];
  if (draggedId && (next?.id === draggedId || previous?.id === draggedId)) {
    return `day ${day.dayNumber}, where it is now`;
  }
  if (next) return `day ${day.dayNumber}, before ${next.title}`;
  if (previous) return `day ${day.dayNumber}, after ${previous.title}`;
  return `day ${day.dayNumber}, as its first stop`;
}
