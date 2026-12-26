/** A compact view of a trip for the model: enough to edit it, and no provider content. */
import { clip } from '../../lib/prompt.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import type { TripRendering } from './prompts.ts';

export function renderTrip(
  itinerary: Itinerary,
  keep: ReadonlySet<string> = new Set(),
  frozen: ReadonlySet<string> = new Set(),
): TripRendering {
  return {
    destination: clip(itinerary.destination, 120),
    currency: itinerary.currency,
    budget: itinerary.totalBudget || null,
    days: itinerary.days.map((day) => ({
      dayNumber: day.dayNumber,
      date: day.date,
      city: day.city && clip(day.city, 80),
      stops: day.activities.map((a) => ({
        id: a.id,
        time: a.time,
        title: clip(a.title, 120),
        type: a.type,
        durationMinutes: a.durationMinutes,
        cost: a.estimatedCost,
        locked: a.isLocked,
        hourSet: a.timeChosen === true,
        mustKeep: Boolean(a.isMandatory) || keep.has(a.id),
        frozen: frozen.has(a.id),
        // codes only: warning messages may quote opening hours
        warnings: (a.warnings ?? []).map((w) => w.code),
      })),
    })),
  };
}
