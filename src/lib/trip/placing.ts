/** Where a stop goes on a day, when only the day has been said. */

import { TIME_BOUND } from '../../../shared/engine/ops.ts';
import { insertActivityAtBestSlot, isFixedActivity } from '../../../shared/engine/schedule.ts';
import type { Activity, DayPlan, TravelPreferences } from '../../../shared/schemas.ts';

type Untimed = Omit<Activity, 'time'> & { time?: string };

/** The position on a day where a stop belongs at its time or, without one, disturbs the plan least. */
export const slotFor = (day: DayPlan, stop: Untimed, preferences?: TravelPreferences): number =>
  insertActivityAtBestSlot(day, stop, preferences?.dayEnd ? { dayEnd: preferences.dayEnd } : {}).index;

/**
 * The same for a stop that comes from another day. A meal, a night out, a journey and blocked time
 * keep their hour; when a sight was planned on the day it leaves says nothing about this one.
 */
export function slotOnDay(day: DayPlan, activity: Activity, preferences?: TravelPreferences): number {
  const stop: Untimed = { ...activity };
  if (!isFixedActivity(activity) && !TIME_BOUND.has(activity.type)) delete stop.time;
  return slotFor(day, stop, preferences);
}
