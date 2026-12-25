/** Pure questions about a trip that more than one screen asks. */

import { addDays, nowTimeInTimeZone, todayInTimeZone, tryParseTime } from '../../../shared/engine/time.ts';
import type { Activity, DayPlan, Itinerary } from '../../../shared/schemas.ts';

export const DAY_COLOR_COUNT = 8;

/** 1..8, for the day colour of list, map and calendar. */
export function dayColorNumber(dayNumber: number): number {
  return ((((dayNumber - 1) % DAY_COLOR_COUNT) + DAY_COLOR_COUNT) % DAY_COLOR_COUNT) + 1;
}

export interface Stop {
  activity: Activity;
  dayNumber: number;
  date: string;
  /** Position in the day, from 0. */
  index: number;
  /** `index + 1`, the number shown on pins. */
  number: number;
  color: number;
}

const stopsOfDay = (day: DayPlan): Stop[] =>
  day.activities.map((activity, index) => ({
    activity,
    dayNumber: day.dayNumber,
    date: day.date,
    index,
    number: index + 1,
    color: dayColorNumber(day.dayNumber),
  }));

export function allStops(itinerary: Itinerary): Stop[] {
  return itinerary.days.flatMap(stopsOfDay);
}

export function stopsForDay(itinerary: Itinerary, dayNumber: number): Stop[] {
  const day = itinerary.days.find((d) => d.dayNumber === dayNumber);
  return day ? stopsOfDay(day) : [];
}

export function findStop(itinerary: Itinerary, activityId: string): Stop | undefined {
  return allStops(itinerary).find((s) => s.activity.id === activityId);
}

function neighbour(itinerary: Itinerary, activityId: string, offset: number): Stop | undefined {
  const stop = findStop(itinerary, activityId);
  return stop ? stopsForDay(itinerary, stop.dayNumber)[stop.index + offset] : undefined;
}

/** The stop before this one on the same day. */
export const previousStop = (itinerary: Itinerary, activityId: string) =>
  neighbour(itinerary, activityId, -1);

/** The stop after this one on the same day. */
export const nextStop = (itinerary: Itinerary, activityId: string) => neighbour(itinerary, activityId, 1);

/** Stops with coordinates, i.e. those a map can show. Numbers stay those of the full day. */
export function locatedStops(itinerary: Itinerary, dayNumber?: number): Stop[] {
  const stops = dayNumber === undefined ? allStops(itinerary) : stopsForDay(itinerary, dayNumber);
  return stops.filter((s) => s.activity.coordinates !== undefined);
}

export function tripDateRange(itinerary: Itinerary): { start: string; end: string } | null {
  const dates = itinerary.days.map((d) => d.date).sort();
  const start = dates[0];
  const end = dates.at(-1);
  return start && end ? { start, end } : null;
}

export function isTripActiveOn(itinerary: Itinerary, date: string): boolean {
  const range = tripDateRange(itinerary);
  return range !== null && date >= range.start && date <= range.end;
}

export function dayForDate(itinerary: Itinerary, date: string): DayPlan | undefined {
  return itinerary.days.find((d) => d.date === date);
}

export interface LocalMoment {
  date: string;
  time: string;
}

/** The wall clock at the destination (the device's own zone when the trip has none). */
export function destinationNow(itinerary: Itinerary, now: Date = new Date()): LocalMoment {
  return {
    date: todayInTimeZone(itinerary.timeZone, now),
    time: nowTimeInTimeZone(itinerary.timeZone, now),
  };
}

export function isTripHappeningToday(itinerary: Itinerary, now: Date = new Date()): boolean {
  return isTripActiveOn(itinerary, destinationNow(itinerary, now).date);
}

/**
 * What is going on at a local moment. `current` includes a stop of the previous day that runs past
 * midnight; `next` is the first stop that has not started yet, on that day or a later one.
 */
export function currentAndNextStop(
  itinerary: Itinerary,
  moment: LocalMoment,
): { current: Stop | undefined; next: Stop | undefined } {
  const minute = tryParseTime(moment.time) ?? 0;
  const yesterday = addDays(moment.date, -1);
  const stops = allStops(itinerary);
  const running = (stop: Stop) => {
    const start = tryParseTime(stop.activity.time);
    if (start === null) return false;
    const at = stop.date === moment.date ? minute : stop.date === yesterday ? minute + 1440 : -1;
    return at >= start && at < start + stop.activity.durationMinutes;
  };
  const upcoming = stops
    .filter((s) => s.date > moment.date || (s.date === moment.date && s.activity.time > moment.time))
    .sort((a, b) => a.date.localeCompare(b.date) || a.activity.time.localeCompare(b.activity.time));
  return { current: stops.filter(running).at(-1), next: upcoming[0] };
}
