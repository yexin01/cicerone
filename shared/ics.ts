/**
 * RFC 5545 calendar export. Times are the wall clock of where the stop is: tagged with its zone when
 * that is known, floating ("09:00 wherever you are") otherwise.
 */

import type { Activity, Itinerary, LatLng, TripLogistics } from './schemas.ts';
import {
  MINUTES_PER_DAY,
  addDays,
  formatTime,
  isValidDate,
  normalizeTime,
  nowTimeInTimeZone,
  parseTime,
  todayInTimeZone,
} from './engine/time.ts';
import { timelineStarts } from './engine/schedule.ts';
import { activityMapsUrl, isValidCoordinates } from './links.ts';
import { knownTimeZone } from './storage.ts';

export interface IcsOptions {
  /** When the file is made (`DTSTAMP`). Defaults to the trip's own last change. */
  now?: string | Date;
  calendarName?: string;
  /** The time zone at a point, for trips that go from one into another. */
  zoneAt?: (at: LatLng) => string | null;
}

interface CalendarEvent {
  uid: string;
  date: string;
  startMin: number;
  durationMinutes: number;
  summary: string;
  location?: string;
  description?: string;
  coordinates?: LatLng;
  url?: string;
  zone?: string;
}

/** Arrivals and departures are moments; this makes them visible in a calendar grid. */
const TRANSFER_MINUTES = 30;
/** The schema sets no upper bound, and an absurd duration would not fit a calendar date. */
const MAX_EVENT_MINUTES = 30 * MINUTES_PER_DAY;
const MAX_LINE_OCTETS = 75;
const MS_PER_DAY = 86_400_000;

export function escapeIcsText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{Cc}\n\t]/gu, '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

function utf8Octets(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  return code < 0x10000 ? 3 : 4;
}

/** Folds a content line at 75 octets without splitting a character. */
export function foldIcsLine(line: string): string {
  const parts: string[] = [];
  let current = '';
  let octets = 0;
  for (const char of line) {
    const size = utf8Octets(char);
    if (octets + size > MAX_LINE_OCTETS) {
      parts.push(current);
      // The leading space of a continuation line counts towards its length.
      current = ' ';
      octets = 1;
    }
    current += char;
    octets += size;
  }
  parts.push(current);
  return parts.join('\r\n');
}

/** Keeps UIDs to safe characters without letting two different ids collide. */
const uidPart = (id: string) =>
  Array.from(id, (c) => (/[\w.-]/.test(c) ? c : `=${(c.codePointAt(0) ?? 0).toString(16)}`)).join('');

function activityEvent(
  activity: Activity,
  date: string,
  startMin: number | null | undefined,
  itinerary: Itinerary,
): CalendarEvent | null {
  if (startMin === null || startMin === undefined || !isValidDate(date)) return null;
  const place = activity.place?.provider === 'google' ? undefined : activity.place;
  const maps = activityMapsUrl(activity, itinerary) ?? undefined;
  const description = [
    activity.description,
    ...(activity.tips ?? []).map((tip) => `Tip: ${tip}`),
    activity.userNotes && `Notes: ${activity.userNotes}`,
    maps && `Map: ${maps}`,
  ]
    .filter(Boolean)
    .join('\n');
  return {
    uid: `${uidPart(itinerary.id)}.${uidPart(activity.id)}@cicerone`,
    date,
    startMin,
    durationMinutes: activity.durationMinutes,
    summary: activity.title.trim() || 'Untitled stop',
    location: activity.location.trim() || place?.address || place?.name,
    description,
    ...(isValidCoordinates(activity.coordinates) ? { coordinates: activity.coordinates } : {}),
    url: maps,
  };
}

function transferEvent(
  kind: 'arrival' | 'departure',
  transfer: TripLogistics['arrival'],
  date: string | undefined,
  tripId: string,
): CalendarEvent | null {
  const time = normalizeTime(transfer.time);
  if (!time || !date || !isValidDate(date)) return null;
  const where = transfer.location.trim();
  const name = kind === 'arrival' ? 'Arrival' : 'Departure';
  return {
    uid: `${uidPart(tripId)}.${kind}@cicerone`,
    date,
    startMin: parseTime(time),
    durationMinutes: TRANSFER_MINUTES,
    summary: `${name} by ${transfer.type}${where ? ` (${where})` : ''}`,
    location: transfer.address?.trim() || where,
    description: transfer.reference ? `Reference: ${transfer.reference}` : '',
    ...(isValidCoordinates(transfer.coordinates) ? { coordinates: transfer.coordinates } : {}),
  };
}

function collectEvents(itinerary: Itinerary): CalendarEvent[] {
  const events = itinerary.days.flatMap((day) => {
    // A small-hours stop that closes an evening starts on the next date.
    const starts = timelineStarts(day.activities);
    return day.activities.flatMap((a, i) => activityEvent(a, day.date, starts[i], itinerary) ?? []);
  });

  const days = [...itinerary.days].sort((a, b) => a.dayNumber - b.dayNumber);
  const { startDate, durationDays, logistics } = itinerary;
  const firstDate = days[0]?.date ?? startDate;
  const lastDate =
    days.at(-1)?.date ??
    (startDate && isValidDate(startDate) ? addDays(startDate, (durationDays ?? 1) - 1) : undefined);
  const arrival = transferEvent('arrival', logistics.arrival, firstDate, itinerary.id);
  const departure = transferEvent('departure', logistics.departure, lastDate, itinerary.id);
  const all = [...(arrival ? [arrival] : []), ...events, ...(departure ? [departure] : [])];

  // Two entries with one UID would overwrite each other on import. `uidPart` never writes "~".
  const seen = new Map<string, number>();
  return all.map((event) => {
    const n = (seen.get(event.uid) ?? 0) + 1;
    seen.set(event.uid, n);
    return n === 1 ? event : { ...event, uid: event.uid.replace('@', `~${n}@`) };
  });
}

const endMinute = ({ startMin, durationMinutes }: CalendarEvent) =>
  startMin + Math.min(durationMinutes, MAX_EVENT_MINUTES);

/** `YYYYMMDDTHHMM00` for `minutes` after midnight of `date`, rolling over to later days. */
function localStamp(date: string, minutes: number): string {
  const day = addDays(date, Math.floor(minutes / MINUTES_PER_DAY));
  return `${day.replace(/-/g, '')}T${formatTime(minutes % MINUTES_PER_DAY).replace(':', '')}00`;
}

/* ------------------------------------------------------------------ */
/* VTIMEZONE                                                           */
/* ------------------------------------------------------------------ */

/** Local minus UTC, in minutes. */
function offsetAt(instant: number, zone: string): number {
  const at = new Date(instant);
  const wall = Date.parse(`${todayInTimeZone(zone, at)}T${nowTimeInTimeZone(zone, at)}:00Z`);
  return Math.round((wall - Math.floor(instant / 60_000) * 60_000) / 60_000);
}

function offsetText(minutes: number): string {
  const size = Math.abs(minutes);
  const hours = String(Math.floor(size / 60)).padStart(2, '0');
  return `${minutes < 0 ? '-' : '+'}${hours}${String(size % 60).padStart(2, '0')}`;
}

function observance(kind: 'STANDARD' | 'DAYLIGHT', start: string, from: number, to: number): string[] {
  return [
    `BEGIN:${kind}`,
    `DTSTART:${start}`,
    `TZOFFSETFROM:${offsetText(from)}`,
    `TZOFFSETTO:${offsetText(to)}`,
    `END:${kind}`,
  ];
}

/** About 11 km. Closer to a border than that, the tables that know zones by position are unreliable. */
const BORDER_DEGREES = 0.1;

/**
 * Gives every event the zone it happens in. A trip has one zone, but London and Paris do not. A stop
 * near a border keeps the trip's zone, and one without a location is where the stop before it was.
 */
function withZones(events: CalendarEvent[], home: string | undefined, zoneAt: IcsOptions['zoneAt']) {
  const onLand = (lat: number, lng: number) => {
    const at = { lat: Math.max(-90, Math.min(90, lat)), lng: ((lng + 540) % 360) - 180 };
    const zone = knownTimeZone(zoneAt?.(at) ?? undefined);
    return zone?.startsWith('Etc/') ? undefined : zone;
  };
  const own = events.map(({ coordinates, date }) => {
    if (!coordinates) return undefined;
    const { lat, lng } = coordinates;
    const zone = onLand(lat, lng);
    if (!zone || !home) return zone ?? home;
    const noon = Date.parse(`${date}T12:00:00Z`);
    const wide = BORDER_DEGREES / Math.max(0.1, Math.cos((lat * Math.PI) / 180));
    const around = [
      zone,
      onLand(lat + BORDER_DEGREES, lng),
      onLand(lat - BORDER_DEGREES, lng),
      onLand(lat, lng + wide),
      onLand(lat, lng - wide),
    ];
    return around.some((z) => z && offsetAt(noon, z) === offsetAt(noon, home)) ? home : zone;
  });
  let zone = own.find((z) => z !== undefined) ?? home;
  return events.map((event, i) => {
    zone = own[i] ?? zone;
    return zone ? { ...event, zone } : event;
  });
}

/** RFC 5545 requires a definition for every `TZID`; this one covers the dates the events use. */
function timeZoneComponent(zone: string, events: CalendarEvent[]): string[] {
  const dates = events.flatMap((e) => {
    const day = Date.parse(`${e.date}T00:00:00Z`);
    return [day, day + endMinute(e) * 60_000];
  });
  const first = dates.reduce((a, b) => Math.min(a, b)) - 2 * MS_PER_DAY;
  // Bounded so that a trip with a stray date far away cannot make this scan centuries.
  const last = Math.min(dates.reduce((a, b) => Math.max(a, b)) + 3 * MS_PER_DAY, first + 15_000 * MS_PER_DAY);

  let offset = offsetAt(first, zone);
  const lines = ['BEGIN:VTIMEZONE', `TZID:${zone}`];
  lines.push(...observance('STANDARD', '19700101T000000', offset, offset));
  // No zone changes its clocks twice within a week.
  for (let t = first; t < last; t += 7 * MS_PER_DAY) {
    const next = offsetAt(t + 7 * MS_PER_DAY, zone);
    if (next === offset) continue;
    let before = t;
    let after = t + 7 * MS_PER_DAY;
    while (after - before > 60_000) {
      const middle = before + Math.floor((after - before) / 120_000) * 60_000;
      if (offsetAt(middle, zone) === offset) before = middle;
      else after = middle;
    }
    // The onset is written in the wall time in force just before the change.
    const onset = new Date(after + offset * 60_000).toISOString().slice(0, 19).replace(/[-:]/g, '');
    lines.push(...observance(next > offset ? 'DAYLIGHT' : 'STANDARD', onset, offset, next));
    offset = next;
  }
  lines.push('END:VTIMEZONE');
  return lines;
}

/* ------------------------------------------------------------------ */
/* Calendar                                                            */
/* ------------------------------------------------------------------ */

function stamp(itinerary: Itinerary, now: string | Date | undefined): string {
  for (const candidate of [now, itinerary.updatedAt, itinerary.createdAt]) {
    const date = candidate === undefined ? null : new Date(candidate);
    if (date && !Number.isNaN(date.getTime())) {
      return date.toISOString().replace(/[-:]|\.\d{3}/g, '');
    }
  }
  return '19700101T000000Z';
}

function eventLines(event: CalendarEvent, dtstamp: string): string[] {
  const tz = event.zone ? `;TZID=${event.zone}` : '';
  const lines = [
    'BEGIN:VEVENT',
    `UID:${event.uid}`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART${tz}:${localStamp(event.date, event.startMin)}`,
  ];
  // An end equal to the start is not allowed; leaving it out means the same thing.
  if (event.durationMinutes > 0) lines.push(`DTEND${tz}:${localStamp(event.date, endMinute(event))}`);
  lines.push(`SUMMARY:${escapeIcsText(event.summary)}`);
  if (event.location) lines.push(`LOCATION:${escapeIcsText(event.location)}`);
  if (event.description) lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`);
  if (event.coordinates) {
    lines.push(`GEO:${event.coordinates.lat.toFixed(6)};${event.coordinates.lng.toFixed(6)}`);
  }
  if (event.url) lines.push(`URL:${event.url}`);
  lines.push('END:VEVENT');
  return lines;
}

/**
 * One event per activity, plus arrival and departure when their times are known. UIDs depend only
 * on the trip and activity ids, so importing again updates events instead of duplicating them.
 */
export function buildIcs(itinerary: Itinerary, opts: IcsOptions = {}): string {
  const home = knownTimeZone(itinerary.timeZone);
  const events = withZones(collectEvents(itinerary), home, opts.zoneAt);
  const zones = [...new Set(events.flatMap((event) => event.zone ?? []))];
  const name = escapeIcsText(
    opts.calendarName?.trim() || itinerary.title.trim() || itinerary.destination.trim() || 'Trip',
  );
  const dtstamp = stamp(itinerary, opts.now);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Cicerone//Trip Planner//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `NAME:${name}`,
    `X-WR-CALNAME:${name}`,
    ...(zones[0] ? [`X-WR-TIMEZONE:${home ?? zones[0]}`] : []),
    ...zones.flatMap((zone) =>
      timeZoneComponent(
        zone,
        events.filter((event) => event.zone === zone),
      ),
    ),
    ...events.flatMap((event) => eventLines(event, dtstamp)),
    'END:VCALENDAR',
  ];
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}
