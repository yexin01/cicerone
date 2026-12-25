/** Keeps a change to what it says: stops further down the day do not slide around with it. */

import { applyOps } from '../../../../shared/engine/ops.ts';
import { timelineStarts } from '../../../../shared/engine/schedule.ts';
import type { ItineraryOp } from '../../../../shared/ops.ts';
import type { Itinerary, TravelPreferences } from '../../../../shared/schemas.ts';

/**
 * An edit lets the stops after it slide earlier to close gaps, which can put them ahead of their
 * opening time. This asks for those stops to keep their time; the ones that have to give way
 * because the change needs the room still do. Returns the ops with the requests added.
 */
export function keepTimes(
  trip: Itinerary,
  ops: ItineraryOp[],
  preferences: TravelPreferences,
): ItineraryOp[] {
  const result = applyOps(trip, ops, { preferences });
  const named = new Set(
    ops.flatMap((op) => (op.op === 'update_activity' && op.patch.time ? [op.activityId] : [])),
  );
  const reorders = ops.some((op) => op.op === 'reorder_day');
  const pins: ItineraryOp[] = [];
  for (const day of trip.days) {
    const next = result.itinerary.days.find((d) => d.dayNumber === day.dayNumber);
    if (!next) continue;
    const before = timelineStarts(day.activities);
    const after = timelineStarts(next.activities);
    day.activities.forEach((activity, i) => {
      const at = next.activities.findIndex((a) => a.id === activity.id);
      const pulled = (after[at] ?? Infinity) < (before[i] ?? 0);
      // Stops that trade places are meant to take new times.
      if (pulled && !(reorders && at !== i) && !named.has(activity.id)) {
        pins.push({ op: 'update_activity', activityId: activity.id, patch: { time: activity.time } });
      }
    });
  }
  return pins.length ? [...ops, ...pins] : ops;
}
