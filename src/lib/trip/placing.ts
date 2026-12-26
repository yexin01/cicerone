/** Where a new stop goes on a day, when only the day has been said. */

import { insertActivityAtBestSlot } from '../../../shared/engine/schedule.ts';
import type { NewActivity } from '../../../shared/ops.ts';
import type { DayPlan, Itinerary } from '../../../shared/schemas.ts';
import { getProfileForRequest } from '../stores/profile.ts';
import { effectivePreferences } from './itinerary.ts';

/** The position where the stop belongs at its time or, without one, disturbs the plan least. */
export function slotFor(trip: Itinerary, day: DayPlan, stop: NewActivity): number {
  const { dayEnd } = effectivePreferences(trip, getProfileForRequest().preferences);
  const blank = { description: '', location: '', estimatedCost: 0, isLocked: false } as const;
  const candidate = { ...blank, feedback: 'neutral' as const, ...stop, id: 'new' };
  return insertActivityAtBestSlot(day, candidate, dayEnd ? { dayEnd } : {}).index;
}
