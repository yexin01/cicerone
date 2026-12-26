/** The hours of a day there is something to plan in. */

import { paceSettings } from '../personalization.ts';
import type { TravelPreferences, TripLogistics } from '../schemas.ts';
import { SMALL_HOURS_END } from './internal.ts';
import { dayEndMinutes } from './schedule.ts';
import { MINUTES_PER_DAY, normalizeTime, parseTime, tryParseTime } from './time.ts';
import { ARRIVAL_BUFFER_MINUTES, departureLimit } from './validate.ts';

/** Minutes of the day, past 1440 after midnight. `start >= end`: there is no time to do anything. */
export interface DayWindow {
  start: number;
  end: number;
  /** Nothing at all may run past this (a departure). A night out may otherwise outlast `end`. */
  cutoff?: number;
}

export function dayWindow(preferences: TravelPreferences): DayWindow {
  const pace = paceSettings(preferences.pace);
  let start = tryParseTime(preferences.dayStart) ?? parseTime(pace.dayStart);
  let end = dayEndMinutes(preferences.dayEnd ?? pace.dayEnd, start) ?? MINUTES_PER_DAY;
  // the small hours are a late end; anything later "before the start" was not meant as one
  if (end >= MINUTES_PER_DAY + SMALL_HOURS_END) end = MINUTES_PER_DAY;
  if (preferences.avoid?.includes('early_mornings')) start = Math.max(start, 10 * 60);
  if (preferences.avoid?.includes('late_nights')) end = Math.min(end, 21 * 60 + 30);
  return { start, end };
}

/** The part of a day that is left once arrival and departure are taken out. */
export function travelDayWindow(
  base: DayWindow,
  logistics: TripLogistics,
  dayNumber: number,
  dayNumbers: readonly number[],
): DayWindow {
  let { start, end } = base;
  const arrival = dayNumber === Math.min(...dayNumbers) ? normalizeTime(logistics.arrival.time) : null;
  if (arrival) start = Math.max(start, parseTime(arrival) + ARRIVAL_BUFFER_MINUTES[logistics.arrival.type]);
  const home = departureLimit(logistics, dayNumber, dayNumbers);
  if (!home) return { ...base, start, end };
  const cutoff = Math.max(0, home.over);
  end = Math.min(end, cutoff);
  return { start, end, cutoff };
}

/** Less than an hour is not worth planning anything in. */
export const hasFreeTime = ({ start, end }: DayWindow): boolean => end - start >= 60;
