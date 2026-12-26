/** Why a day with nothing on it is not there to be planned. */

import { dayWindow, hasFreeTime, travelDayWindow } from '../../../shared/engine/dayWindow.ts';
import { normalizeTime, parseTime } from '../../../shared/engine/time.ts';
import type { DayPlan, Itinerary } from '../../../shared/schemas.ts';
import type { LocalMoment } from './selectors.ts';

/** A sentence for the empty day, or `null` when there is time to plan something. */
export function whyLeftFree(trip: Itinerary, day: DayPlan, now: LocalMoment): string | null {
  if (day.date < now.date) return 'Nothing was planned for this day.';
  const { arrival, departure } = trip.logistics;
  const usual = dayWindow(trip.preferences ?? {});
  const numbers = trip.days.map((d) => d.dayNumber);
  const left = travelDayWindow(usual, trip.logistics, day.dayNumber, numbers);
  if (!hasFreeTime(left)) {
    const journeys = [
      ...(left.start > usual.start ? [`arrive at ${normalizeTime(arrival.time)}`] : []),
      ...(left.end < usual.end ? [`leave at ${normalizeTime(departure.time)}`] : []),
    ];
    return journeys.length > 0 ? `Nothing planned: you ${journeys.join(' and ')}.` : null;
  }
  const late = day.date === now.date && !hasFreeTime({ ...left, start: parseTime(now.time) });
  return late ? 'Nothing planned for the rest of today.' : null;
}
