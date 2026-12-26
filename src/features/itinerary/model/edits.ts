/** The operations behind the buttons of the timeline. Stored order is the order: nothing is sorted. */

import { SMALL_HOURS_END, isFixedActivity, timelineStarts } from '../../../../shared/engine/schedule.ts';
import { MINUTES_PER_DAY, tryParseTime } from '../../../../shared/engine/time.ts';
import type { ItineraryOp, NewActivity } from '../../../../shared/ops.ts';
import type { Activity, DayPlan, TravelPreferences } from '../../../../shared/schemas.ts';
import { slotFor } from '../../../lib/trip/placing.ts';

/** Stops the traveler pinned down: they are not dragged or nudged until unlocked. */
export const isAnchored = (activity: Activity): boolean => isFixedActivity(activity);

/** Stops nothing may swap out or clear away behind the traveler's back. */
export const isProtected = (activity: Activity): boolean =>
  isFixedActivity(activity) || activity.isMandatory === true;

/** One place up (-1) or down (+1); `null` when that is not possible. */
export function moveStep(
  day: DayPlan,
  activityId: string,
  step: -1 | 1,
): { ops: ItineraryOp[]; position: number; count: number } | null {
  const ids = day.activities.map((a) => a.id);
  const from = ids.indexOf(activityId);
  const to = from + step;
  const activity = day.activities[from];
  if (!activity || isAnchored(activity) || to < 0 || to >= ids.length) return null;
  ids.splice(from, 1);
  ids.splice(to, 0, activityId);
  return {
    ops: [{ op: 'reorder_day', dayNumber: day.dayNumber, activityIds: ids }],
    position: to + 1,
    count: ids.length,
  };
}

const clip = (text: string | undefined, max: number) => text?.slice(0, max);

/**
 * The same stop again, without what belongs to the first visit (time, locks, what was paid). Only a
 * verified stop keeps its place reference: adding one with a place marks it verified.
 */
export function copyOf(activity: Activity): NewActivity {
  const { type, place, coordinates, priceDetail, googleMapsUrl, imageUrl, tags, tips, links } = activity;
  const description = clip(activity.description, 2000);
  const location = clip(activity.location, 300);
  const why = clip(activity.why, 400);
  return {
    title: activity.title.slice(0, 200) || 'Untitled stop',
    type,
    durationMinutes: Math.min(1440, Math.max(5, Math.round(activity.durationMinutes) || 60)),
    estimatedCost: activity.estimatedCost,
    ...(description ? { description } : {}),
    ...(location ? { location } : {}),
    ...(coordinates ? { coordinates } : {}),
    ...(place && activity.verification === 'verified' ? { place } : {}),
    ...(priceDetail ? { priceDetail } : {}),
    ...(googleMapsUrl ? { googleMapsUrl } : {}),
    ...(imageUrl ? { imageUrl } : {}),
    ...(tags ? { tags } : {}),
    ...(why ? { why } : {}),
    ...(tips ? { tips } : {}),
    ...(links ? { links } : {}),
    ...(activity.userNotes ? { userNotes: activity.userNotes } : {}),
  };
}

export interface Placement {
  dayNumber: number;
  /** Right after this stop (the "+" between two cards). */
  afterId?: string | undefined;
  /** Exactly this position (a drop). */
  index?: number | undefined;
}

/** Whether a stop that starts at this time can stand right after the one at `index`. */
function belongsAfter(activities: Activity[], index: number, time: string | undefined): boolean {
  const wanted = tryParseTime(time);
  if (wanted === null) return true;
  const starts = timelineStarts(activities);
  const from = starts[index] ?? 0;
  const until = starts[index + 1] ?? Infinity;
  const start = wanted < SMALL_HOURS_END && from > wanted ? wanted + MINUTES_PER_DAY : wanted;
  return from <= start && start <= until;
}

/**
 * Adds a new stop. Without a position, the engine's best slot for the day is taken: where the time
 * belongs, or where it disturbs the plan least. A time that was asked for also outranks the gap whose
 * "+" was pressed: an evening concert put in after breakfast would push the whole day behind it.
 */
export function addStopOp(
  day: DayPlan,
  draft: NewActivity,
  placement: Omit<Placement, 'dayNumber'> = {},
  preferences?: TravelPreferences,
): ItineraryOp {
  const base = { op: 'add_activity' as const, dayNumber: day.dayNumber, activity: draft };
  const after = day.activities.findIndex((a) => a.id === placement.afterId);
  if (placement.afterId && after !== -1 && belongsAfter(day.activities, after, draft.time)) {
    return { ...base, afterActivityId: placement.afterId };
  }
  if (placement.index !== undefined) return { ...base, index: placement.index };
  const index = slotFor(
    day,
    {
      ...draft,
      id: 'draft',
      description: draft.description ?? '',
      location: draft.location ?? '',
      estimatedCost: draft.estimatedCost ?? 0,
      isLocked: false,
      feedback: 'neutral',
    },
    preferences,
  );
  return { ...base, index };
}

/** Removes everything that was not pinned down. A title and summary go with the plan they are about. */
export function clearDay(day: DayPlan): { ops: ItineraryOp[]; kept: number } {
  const ops: ItineraryOp[] = day.activities
    .filter((a) => !isProtected(a))
    .map((a) => ({ op: 'remove_activity', activityId: a.id }));
  const kept = day.activities.length - ops.length;
  if (kept === 0 && ops.length > 0) {
    ops.push({ op: 'update_day', dayNumber: day.dayNumber, patch: { title: '', summary: '' } });
  }
  return { ops, kept };
}
