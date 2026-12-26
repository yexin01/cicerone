/** Pure questions about a trip that more than one screen asks. */

import { centroid } from '../../../shared/engine/geo.ts';
import { timelineStarts } from '../../../shared/engine/schedule.ts';
import {
  MINUTES_PER_DAY,
  diffDays,
  isValidDate,
  nowTimeInTimeZone,
  todayInTimeZone,
  tryParseTime,
} from '../../../shared/engine/time.ts';
import type { Activity, ActivityType, DayPlan, Itinerary, LatLng } from '../../../shared/schemas.ts';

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

/**
 * Whether a stop of this type stands for a place someone might go to. A note, a transfer or a
 * blocked hour is not a claim about the world.
 */
export const claimsAPlace = (type: ActivityType): boolean =>
  !['blocked', 'transport', 'logistics', 'custom'].includes(type);

/** Whether anybody has said what it costs. What is free says so; a bare 0 only means "no idea". */
export const isPriceKnown = (stop: Partial<Pick<Activity, 'estimatedCost' | 'priceDetail'>>): boolean =>
  (stop.estimatedCost ?? 0) > 0 || stop.priceDetail?.category === 'free';

/** The stops that are looked up: those that claim a place, and the traveler's own with a place chosen. */
export const placeStops = (itinerary: Itinerary): Stop[] =>
  allStops(itinerary).filter((s) => s.activity.place !== undefined || claimsAPlace(s.activity.type));

export interface Places {
  total: number;
  verified: number;
  /** Located, but the name could not be compared. */
  ambiguous: number;
  /** Where the matched places come from. */
  sources: string[];
  /** All of them are the demo's made-up places, which nobody should take for real ones. */
  sample: boolean;
}

const PROVIDER_NAMES = {
  google: 'Google Maps',
  osm: 'OpenStreetMap',
  wikipedia: 'Wikipedia',
  mock: 'demo data',
} as const;

/** How many of the stops are known to be real places, and from whom. */
export function placesOf(itinerary: Itinerary): Places {
  const stops = placeStops(itinerary);
  const providers = new Set(stops.flatMap((s) => (s.activity.place ? [s.activity.place.provider] : [])));
  return {
    total: stops.length,
    verified: stops.filter((s) => s.activity.verification === 'verified').length,
    ambiguous: stops.filter((s) => s.activity.verification === 'ambiguous').length,
    sources: [...providers].map((provider) => PROVIDER_NAMES[provider]),
    sample: providers.size === 1 && providers.has('mock'),
  };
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

/** Where to look for a place of a day: the middle of its stops, otherwise the trip's center. */
export function searchCentre(itinerary: Itinerary, dayNumber: number | undefined): LatLng | undefined {
  const stops = dayNumber === undefined ? [] : locatedStops(itinerary, dayNumber);
  return centroid(stops.flatMap((s) => s.activity.coordinates ?? [])) ?? itinerary.center ?? undefined;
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

/**
 * What is going on at a local moment. Stops sit on the timeline as the engine reads them: a 00:30
 * bar that closes an evening belongs to that evening, so at 00:40 the next morning it is `current`.
 * `next` is the first stop that has not started yet, on that day or a later one.
 */
export function currentAndNextStop(
  itinerary: Itinerary,
  moment: LocalMoment,
): { current: Stop | undefined; next: Stop | undefined } {
  const now = tryParseTime(moment.time) ?? 0;
  let current: Stop | undefined;
  let next: { stop: Stop; start: number } | undefined;
  for (const day of itinerary.days) {
    if (!isValidDate(day.date) || !isValidDate(moment.date)) continue;
    // Minutes from the start of the moment's date to the start of this stop's day.
    const offset = diffDays(moment.date, day.date) * MINUTES_PER_DAY;
    const starts = timelineStarts(day.activities);
    for (const stop of stopsOfDay(day)) {
      const local = starts[stop.index];
      if (local === null || local === undefined) continue;
      const start = offset + local;
      if (start <= now && now < start + stop.activity.durationMinutes) current = stop;
      if (start > now && (!next || start < next.start)) next = { stop, start };
    }
  }
  return { current, next: next?.stop };
}

/** Today at the destination is a day of the trip, or its last night out is still going. */
export function isTripHappeningToday(itinerary: Itinerary, now: Date = new Date()): boolean {
  const moment = destinationNow(itinerary, now);
  return (
    isTripActiveOn(itinerary, moment.date) || currentAndNextStop(itinerary, moment).current !== undefined
  );
}
