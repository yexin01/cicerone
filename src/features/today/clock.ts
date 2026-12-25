/**
 * The clock of the trip: what time it is where the traveler is going, whatever zone the device is
 * in. Durations are worked out between real instants, so daylight-saving changes come out right.
 */

import {
  addDays,
  diffDays,
  formatTime,
  MINUTES_PER_DAY,
  nowTimeInTimeZone,
  parseTime,
  todayInTimeZone,
  zonedDateTimeToUtc,
} from '../../../shared/engine/time.ts';
import { knownTimeZone } from '../../../shared/storage.ts';

export function deviceTimeZone(): string {
  try {
    return knownTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? 'UTC';
  } catch {
    return 'UTC';
  }
}

export interface TripClock {
  /** The zone every time on the trip is read in. */
  zone: string;
  deviceZone: string;
  /** False when the trip names no usable zone and the device's is used instead. */
  zoneKnown: boolean;
  date: string;
  /** `HH:MM` at the destination. */
  time: string;
  /** Minutes since midnight at the destination. */
  minutes: number;
  now: Date;
}

export function tripClock(
  timeZone: string | undefined,
  now: Date,
  device: string = deviceTimeZone(),
): TripClock {
  const known = knownTimeZone(timeZone);
  const zone = known ?? device;
  const time = nowTimeInTimeZone(zone, now);
  return {
    zone,
    deviceZone: device,
    zoneKnown: known !== undefined,
    date: todayInTimeZone(zone, now),
    time,
    minutes: parseTime(time),
    now,
  };
}

/** The instant of a minute on a day's timeline; 24:30 is half past midnight the next morning. */
export function instantOf(date: string, minute: number, zone: string): Date {
  const days = Math.floor(minute / MINUTES_PER_DAY);
  return zonedDateTimeToUtc(addDays(date, days), formatTime(minute - days * MINUTES_PER_DAY), zone);
}

/** Real minutes from now until that moment (negative when it has passed). */
export function minutesUntil(date: string, minute: number, zone: string, now: Date): number {
  return Math.round((instantOf(date, minute, zone).getTime() - now.getTime()) / 60_000);
}

/** `HH:MM` on the wall clock of `zone`. */
export function wallTime(instant: Date, zone: string): string {
  return nowTimeInTimeZone(zone, instant);
}

/** How far the wall clock of `zone` is ahead of `base` at that instant, in minutes. */
export function zoneDifference(zone: string, base: string, at: Date): number {
  const days = diffDays(todayInTimeZone(base, at), todayInTimeZone(zone, at));
  return (
    days * MINUTES_PER_DAY + parseTime(nowTimeInTimeZone(zone, at)) - parseTime(nowTimeInTimeZone(base, at))
  );
}
