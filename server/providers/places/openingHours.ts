/**
 * OpenStreetMap `opening_hours` strings -> our weekly `OpeningHours`.
 *
 * The result describes the seven days from the eve of the visit date, so the visit day, the night
 * before it and the night after it are exact even for seasonal rules.
 *
 * Public and school holiday rules are dropped: a weekly pattern cannot express them, and the
 * library would otherwise apply the holidays of a default country.
 */
import OpeningHoursParser from 'opening_hours';
import {
  addDays,
  dayOfWeek,
  diffDays,
  isValidDate,
  zonedDateTimeToUtc,
} from '../../../shared/engine/time.ts';
import type { LatLng, OpeningHours } from '../../../shared/schemas.ts';

/** The length limit of an OSM tag value; anything longer is not a real schedule. */
const MAX_VALUE_LENGTH = 255;
const DAY = 24 * 60;
const WEEK = 7 * DAY;
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const WEEKDAY = '(?:Mo|Tu|We|Th|Fr|Sa|Su|PH|SH)\\b';
const MONTH = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\\b';
const RULE_END = '[+)\\uE000]|off|closed|open';
/**
 * A comma that starts an additional rule ("Mo 9-18, Sa 10-14") rather than continuing a list, such
 * as one of dates ("Jan 1-5, Mar 3-7").
 */
const ADDITIONAL_RULE = new RegExp(
  `(?:(?<=\\d|${RULE_END})\\s*,\\s*(?=${WEEKDAY})|(?<=:\\d\\d|${RULE_END})\\s*,\\s*(?=${MONTH}))`,
  'g',
);
const OFFSET = '(?:\\s*[+-]\\s*\\d+\\s*days?)?';
const HOLIDAY_BEFORE_DAY = new RegExp(`\\b(?:PH|SH)${OFFSET}\\s*,\\s*(?=${WEEKDAY})`, 'g');
const HOLIDAY_AFTER_DAY = new RegExp(
  `(?<=\\b(?:Mo|Tu|We|Th|Fr|Sa|Su)(?:\\[[^\\]]*\\])?)\\s*,\\s*(?:PH|SH)\\b${OFFSET}`,
  'g',
);

function withoutHolidayRules(value: string): string {
  const comments: string[] = [];
  // quoted comments may contain separators
  const masked = value.replace(/"[^"]*"/g, (comment) => `\uE000${comments.push(comment) - 1}\uE000`);
  // `||` rules only say what may apply when nothing else does
  const [primary = ''] = masked.split('||');
  return primary
    .split(';')
    .map((rule) =>
      rule
        .split(ADDITIONAL_RULE)
        .map((part) => part.replace(HOLIDAY_BEFORE_DAY, '').replace(HOLIDAY_AFTER_DAY, '').trim())
        .filter((part) => part && !/\b(?:PH|SH)\b/.test(part))
        .join(', '),
    )
    .filter(Boolean)
    .join('; ')
    .replace(/\uE000(\d+)\uE000/g, (_, index: string) => comments[Number(index)] ?? '');
}

/** A `Date` whose local fields are the wall clock of `date` 00:00, which is what the parser reads. */
function wallClock(date: string): Date {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  return new Date(year, month - 1, day);
}

const isoDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * The parser computes sunrise and sunset in the machine's own clock. Moving the longitude by the
 * difference between the place's offset and ours makes those numbers the place's wall clock.
 */
function sunLongitude(location: LatLng, timeZone: string, date: string): number {
  const noon = wallClock(date);
  noon.setHours(12);
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  const placeOffset =
    (Date.UTC(year, month - 1, day, 12) - zonedDateTimeToUtc(date, '12:00', timeZone).getTime()) / 60_000;
  const shifted = location.lng - ((placeOffset + noon.getTimezoneOffset()) / 60) * 15;
  return ((shifted + 540) % 360) - 180;
}

type Sun = ConstructorParameters<typeof OpeningHoursParser>[1];

/**
 * The night across `midnight` that the rule in force at `moment` has when it stands alone. The
 * library follows the letter, by which a rule for one day also ends the night before it at midnight,
 * and leaves the small hours of a night that another rule has canceled. Nobody means that with
 * "Mo-Th 18:00-01:00; Fr 18:00-03:00; Sa off": a night belongs to the day on which it began.
 */
function nightAcross(parser: OpeningHoursParser, midnight: Date, moment: Date, sun: Sun) {
  const rule_index = parser.getMatchingRule(moment);
  if (rule_index === undefined) return undefined;
  const [before, after] = [new Date(midnight), new Date(midnight)];
  before.setHours(-12);
  after.setHours(12);
  const alone = new OpeningHoursParser(parser.prettifyValue({ rule_index }), sun);
  return alone
    .getOpenIntervals(before, after)
    .find(([start, end]) => start < midnight && end > midnight && end < after);
}

const isMidnight = (d: Date) => d.getHours() === 0 && d.getMinutes() === 0;

interface Span {
  start: number;
  end: number;
  /** `18:00+`: the closing time is the parser's guess. */
  openEnd: boolean;
}

/** Open spans in minutes from `first` 00:00, or `undefined` when the value does not say. */
function openSpans(parser: OpeningHoursParser, first: string, sun: Sun): Span[] | undefined {
  const minutes = (d: Date) => diffDays(first, isoDate(d)) * DAY + d.getHours() * 60 + d.getMinutes();
  const spans: Span[] = [];
  const from = wallClock(addDays(first, -1));
  const to = wallClock(addDays(first, 8));
  for (const [start, end, unknown, comment] of parser.getOpenIntervals(from, to)) {
    const openEnd = unknown && /open end/i.test(comment ?? '');
    // "by appointment" and friends: we do not know, which is not the same as closed
    if (unknown && !openEnd) return undefined;
    let [opens, closes] = [start, end];
    if (isMidnight(end) && end < to) {
      closes = nightAcross(parser, end, new Date(end.getTime() - 60_000), sun)?.[1] ?? end;
    }
    if (isMidnight(start) && start > from) opens = nightAcross(parser, start, start, sun)?.[1] ?? start;
    if (opens < closes) spans.push({ start: minutes(opens), end: minutes(closes), openEnd });
  }
  spans.sort((a, b) => a.start - b.start);
  const merged: Span[] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (!last || span.start > last.end) merged.push(span);
    else {
      last.end = Math.max(last.end, span.end);
      last.openEnd ||= span.openEnd;
    }
  }
  return merged;
}

/** Spans of one week. Openings longer than a day are cut at midnight. */
function weekSpans(spans: Span[]): Span[] {
  return spans.flatMap((span) => {
    if (span.end - span.start <= DAY) return span.start >= 0 && span.start < WEEK ? [span] : [];
    const pieces: Span[] = [];
    for (let at = Math.max(0, span.start); at < Math.min(WEEK, span.end);) {
      const next = Math.min(WEEK, span.end, (Math.floor(at / DAY) + 1) * DAY);
      pieces.push({ ...span, start: at, end: next });
      at = next;
    }
    return pieces;
  });
}

const clock = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

function toOpeningHours(spans: Span[], first: string): OpeningHours {
  const firstDay = dayOfWeek(first);
  const weekday = (minutes: number) => (firstDay + Math.floor(minutes / DAY)) % 7;
  const point = (minutes: number) => ({
    day: weekday(minutes),
    hour: Math.floor((minutes % DAY) / 60),
    minute: minutes % 60,
  });

  if (spans.some((s) => s.start <= 0 && s.end >= WEEK)) {
    return {
      periods: [{ open: { day: 0, hour: 0, minute: 0 } }],
      weekdayDescriptions: [1, 2, 3, 4, 5, 6, 0].map((day) => `${DAY_NAMES[day]}: Open 24 hours`),
    };
  }

  const pieces = weekSpans(spans);
  const periods = pieces
    .map((s) => ({ open: point(s.start), close: point(s.end) }))
    .sort((a, b) => a.open.day - b.open.day || a.open.hour - b.open.hour || a.open.minute - b.open.minute);
  const weekdayDescriptions = [1, 2, 3, 4, 5, 6, 0].map((day) => {
    const ranges = pieces
      .filter((s) => weekday(s.start) === day)
      .map((s) => {
        const start = s.start % DAY;
        if (start === 0 && s.end - s.start === DAY) return 'Open 24 hours';
        if (s.openEnd) return `from ${clock(start)}`;
        return `${clock(start)} – ${clock(s.end % DAY || DAY)}`;
      });
    return `${DAY_NAMES[day]}: ${ranges.join(', ') || 'Closed'}`;
  });
  return { periods, weekdayDescriptions };
}

/**
 * `undefined` means unknown: unreadable, out of date, or depending on something we cannot tell
 * (appointments, a sun that does not rise). `periods: []` means closed all week.
 */
export function parseOsmOpeningHours(
  value: string,
  where: { location: LatLng; timeZone: string; date: string },
): OpeningHours | undefined {
  const { location, timeZone, date } = where;
  if (!value.trim() || value.length > MAX_VALUE_LENGTH || !isValidDate(date)) return undefined;
  try {
    const rules = withoutHolidayRules(value.trim());
    if (!rules) return undefined;
    const sun = /sunrise|sunset|dawn|dusk/i.test(rules)
      ? { lat: String(location.lat), lon: String(sunLongitude(location, timeZone, date)) }
      : null;
    const parser = new OpeningHoursParser(rules, sun);
    // "2025 Mo-Fr 09:00-18:00" reads as closed forever; it is stale data, not a closure
    if (parser.getStructuredWarnings().some((w) => /^(year|date|date_range)_past$/.test(w.type))) {
      return undefined;
    }
    const first = addDays(date, -1);
    const week = Array.from({ length: 7 }, (_, i) => wallClock(addDays(first, i)));
    // "Mo off" alone says nothing about the other days
    const isNeverOpen = rules
      .replace(/"[^"]*"/g, '')
      .split(';')
      .every((rule) => /\b(?:off|closed)\b/i.test(rule));
    if (isNeverOpen && week.some((day) => parser.getMatchingRule(day) === undefined)) return undefined;
    const spans = openSpans(parser, first, sun);
    return spans ? toOpeningHours(spans, first) : undefined;
  } catch {
    return undefined;
  }
}
