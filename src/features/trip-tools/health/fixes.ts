/**
 * The one-tap ways out of a warning.
 *
 * A change to the plan is only offered when a dry run of it shows that the warning goes away,
 * that no other problem appears, that locked stops and booked travel stay where they are, that
 * nothing is sent out before the day starts, and that the rest of the day is not thrown far back.
 * Journeys the dry run does not know yet (a swap creates new neighbours) are filled with
 * straight-line estimates first, so that a warning cannot vanish just because travel is unknown.
 */

import { estimateLegOptions, haversineMeters } from '../../../../shared/engine/geo.ts';
import { checkOpen, openIntervalsForDate } from '../../../../shared/engine/hours.ts';
import { applyOps } from '../../../../shared/engine/ops.ts';
import { dayEndMinutes, isFixedActivity, timelineStarts } from '../../../../shared/engine/schedule.ts';
import {
  MINUTES_PER_DAY,
  addDays,
  formatTime,
  isValidDate,
  normalizeTime,
  roundUpMinutes,
  tryParseTime,
} from '../../../../shared/engine/time.ts';
import { getSelectedOption, legMinutes, pickDefaultOption } from '../../../../shared/engine/transport.ts';
import {
  ARRIVAL_BUFFER_MINUTES,
  DEPARTURE_BUFFER_MINUTES,
  validateItinerary,
  type ValidationResult,
} from '../../../../shared/engine/validate.ts';
import { formatDuration } from '../../../../shared/format.ts';
import type { ItineraryOp } from '../../../../shared/ops.ts';
import type {
  Activity,
  ActivityWarning,
  ActivityWarningCode,
  DayPlan,
  Itinerary,
  OpeningHours,
  TravelPreferences,
} from '../../../../shared/schemas.ts';
import { keepTimes } from '../shared/keepTimes.ts';

export type Fix =
  /** A change code can make. `alsoMoves` names the other stops whose time it changes. */
  | { kind: 'apply'; text: string; label: string; ops: ItineraryOp[]; alsoMoves: string[] }
  | { kind: 'alternatives'; text: string; activityId: string; hint?: string }
  /** Without a day number: the whole trip. */
  | { kind: 'replan'; text: string; dayNumber?: number; instruction: string }
  | { kind: 'details'; text: string; activityId: string }
  | { kind: 'budget'; text: string };

export interface Finding {
  warning: ActivityWarning;
  /** Absent for warnings about the trip or a day as a whole. */
  activityId?: string;
}

export interface FixContext {
  trip: Itinerary;
  preferences: TravelPreferences;
  /** Opening hours by place id, where they have been looked up. */
  hours?: Readonly<Record<string, OpeningHours>> | undefined;
  /** Whether suggestions and re-planning are available. */
  canPlan: boolean;
}

const PERMANENT = /closed permanently/i;
const OPENS_AT = /it opens at (\d{1,2}:\d{2})/;
const CLOSES_AT = /closes at (\d{1,2}:\d{2})/;

/** Warnings that are about two stops getting in each other's way. */
const CLASHES: ReadonlySet<ActivityWarningCode> = new Set<ActivityWarningCode>([
  'overlap',
  'tight_connection',
  'locked_conflict',
]);

/** Shorter visits than this are not worth offering. */
const MIN_VISIT_MINUTES = 15;
/** At most this many changes per warning, so that the choice stays quick. */
const MAX_CHANGES = 2;
/** No fix makes a stop earlier than this when the traveler has not said when their day starts. */
const EARLIEST_SENSIBLE = 8 * 60;

/** How much later a fix may make a stop it does not name. */
const MAX_KNOCK_ON = 60;

/** Times a fix proposes are on the five minutes. */
const roundDown = (minutes: number) => Math.floor(minutes / 5) * 5;

/** Times the traveler or a booking set: no fix moves these. */
export const staysPut = (activity: Activity): boolean =>
  isFixedActivity(activity) || activity.type === 'logistics' || activity.type === 'transport';

const clock = (minutes: number) =>
  formatTime(((minutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY);

interface Located {
  day: DayPlan;
  index: number;
  activity: Activity;
  /** Minutes on the day's timeline; past 1440 after midnight. */
  start: number;
  end: number;
}

function locate(trip: Itinerary, activityId: string): Located | null {
  for (const day of trip.days) {
    const index = day.activities.findIndex((a) => a.id === activityId);
    const activity = day.activities[index];
    if (!activity) continue;
    const start = timelineStarts(day.activities)[index];
    return start === null || start === undefined
      ? null
      : { day, index, activity, start, end: start + activity.durationMinutes };
  }
  return null;
}

/** Fills journeys that have no travel data with straight-line estimates, for checking only. */
export function withEstimatedLegs(trip: Itinerary, preferences: TravelPreferences): Itinerary {
  return {
    ...trip,
    days: trip.days.map((day) => ({
      ...day,
      activities: day.activities.map((activity, i) => {
        const next = day.activities[i + 1];
        if (activity.leg?.options.length || !next?.coordinates || !activity.coordinates) return activity;
        const options = estimateLegOptions(activity.coordinates, next.coordinates);
        const selected = pickDefaultOption(options, preferences);
        return { ...activity, leg: { options, ...(selected ? { selectedOptionId: selected.id } : {}) } };
      }),
    })),
  };
}

/** The journey to the next stop, as the reducer counts it (a quarter hour while it is unknown). */
const travelAfter = (activity: Activity | undefined) => (activity ? Math.ceil(legMinutes(activity)) : 0);

/** The first minute the traveler can be at the stop, coming from the one before. */
function earliestStart(day: DayPlan, index: number): number {
  const previous = day.activities[index - 1];
  const start = timelineStarts(day.activities)[index - 1];
  if (!previous || start === null || start === undefined) return 0;
  return roundUpMinutes(start + previous.durationMinutes + travelAfter(previous), 5);
}

/** Problems and warnings, identified so that "before" and "after" can be compared. */
function serious(result: ValidationResult): Set<string> {
  const keys = new Set<string>();
  for (const [id, warnings] of Object.entries(result.byActivity)) {
    for (const w of warnings) if (w.severity !== 'info') keys.add(`${id}|${w.code}|${w.severity}`);
  }
  for (const w of result.trip) if (w.severity !== 'info') keys.add(`trip|${w.code}|${w.severity}`);
  return keys;
}

/** Straight-line metres walked through a day's located stops, in order. */
function dayDistance(day: DayPlan): number {
  const points = day.activities.flatMap((a) => (a.coordinates ? [a.coordinates] : []));
  return points.reduce((sum, p, i) => (i === 0 ? 0 : sum + haversineMeters(points[i - 1]!, p)), 0);
}

interface Trial {
  /** The stop as it would be. */
  at: Located;
  alsoMoves: string[];
}

interface Candidate {
  text: string;
  label: string;
  ops: ItineraryOp[];
  /** Further proof that this particular change works. */
  accept?: (trial: Trial) => boolean;
}

/** Applies a candidate to a copy and keeps it only if it helps and harms nothing. */
function dryRun(context: FixContext, target: Located, code: ActivityWarningCode, asked: ItineraryOp[]) {
  const { trip, preferences, hours } = context;
  const ops = keepTimes(trip, asked, preferences);
  const result = applyOps(trip, ops, { preferences });
  if (result.errors.length > 0 || result.applied === 0) return null;
  const options = { preferences, ...(hours ? { hoursByPlaceId: { ...hours } } : {}) };
  const before = validateItinerary(withEstimatedLegs(trip, preferences), options);
  const next = withEstimatedLegs(result.itinerary, preferences);
  const after = validateItinerary(next, options);

  // The times the change asks for by name: it promises them, so they have to come out that way.
  const promised = new Map(
    asked.flatMap((op) =>
      op.op === 'update_activity' && op.patch.time ? [[op.activityId, op.patch.time] as const] : [],
    ),
  );
  // Stops that are sent somewhere else altogether: to another day, or into another's place.
  const relocated = new Set(
    asked.flatMap((op) => {
      if (op.op === 'move_activity') return [op.activityId];
      if (op.op !== 'reorder_day') return [];
      const day = trip.days.find((d) => d.dayNumber === op.dayNumber);
      return op.activityIds.filter((other, i) => day?.activities[i]?.id !== other);
    }),
  );

  const id = target.activity.id;
  const family = CLASHES.has(code) ? CLASHES : new Set([code]);
  if (after.byActivity[id]?.some((w) => family.has(w.code) && w.severity !== 'info')) return null;
  const known = serious(before);
  if ([...serious(after)].some((key) => !known.has(key))) return null;

  const alsoMoves: string[] = [];
  for (const day of trip.days) {
    for (const activity of day.activities) {
      const was = locate(trip, activity.id);
      const now = locate(next, activity.id);
      if (!was || !now) continue;
      const moved = now.day.dayNumber !== day.dayNumber || now.activity.time !== activity.time;
      const changed = moved || now.activity.durationMinutes !== activity.durationMinutes;
      if (!changed) continue;
      if (staysPut(activity)) return null;
      if (now.start < was.start && now.start < dayFloor(trip, now.day, preferences)) return null;
      const time = promised.get(activity.id);
      if (time !== undefined && now.activity.time !== time) return null;
      const named = time !== undefined || relocated.has(activity.id);
      if (!named && now.start - was.start > MAX_KNOCK_ON) return null;
      if (moved && activity.id !== id && time === undefined) {
        alsoMoves.push(`${activity.title} to ${now.activity.time}`);
      }
    }
  }
  const at = locate(next, id);
  return at ? { at, alsoMoves, ops } : null;
}

/** The candidates that survive their dry run, best first. */
function proven(
  context: FixContext,
  target: Located,
  code: ActivityWarningCode,
  candidates: Candidate[],
): Fix[] {
  const fixes: Fix[] = [];
  const seen = new Set<string>();
  for (const { text, label, ops, accept } of candidates) {
    if (fixes.length >= MAX_CHANGES) break;
    const key = JSON.stringify(ops);
    if (seen.has(key)) continue;
    seen.add(key);
    const trial = dryRun(context, target, code, ops);
    if (!trial || (accept && !accept(trial))) continue;
    fixes.push({ kind: 'apply', text, label, ops: trial.ops, alsoMoves: trial.alsoMoves });
  }
  return fixes;
}

const retime = (activity: Activity, minutes: number): Candidate['ops'] => [
  { op: 'update_activity', activityId: activity.id, patch: { time: clock(minutes) } },
];

const resize = (activity: Activity, durationMinutes: number): Candidate['ops'] => [
  { op: 'update_activity', activityId: activity.id, patch: { durationMinutes } },
];

const moveTo = (activity: Activity, minutes: number, text: string): Candidate => ({
  text,
  label: `Move ${activity.title} to ${clock(minutes)}`,
  ops: retime(activity, minutes),
});

const shorten = (activity: Activity, length: number, text: string): Candidate => ({
  text,
  label: `Shorten ${activity.title}`,
  ops: resize(activity, length),
});

const fits = (length: number, activity: Activity) =>
  length >= MIN_VISIT_MINUTES && length < activity.durationMinutes;

/** Trading places with the stop before or after, when neither is pinned down. */
function swap(day: DayPlan, index: number, offset: -1 | 1): Candidate | null {
  const activity = day.activities[index];
  const other = day.activities[index + offset];
  if (!activity || !other || staysPut(activity) || staysPut(other)) return null;
  const activityIds = day.activities.map((a) => a.id);
  activityIds[index] = other.id;
  activityIds[index + offset] = activity.id;
  return {
    text: `Swap with ${other.title}`,
    label: `Swap ${activity.title} and ${other.title}`,
    ops: [{ op: 'reorder_day', dayNumber: day.dayNumber, activityIds }],
  };
}

function otherDays(context: FixContext, at: Located, note: string): Candidate[] {
  const { activity, day } = at;
  if (staysPut(activity)) return [];
  return context.trip.days
    .filter((d) => d.dayNumber !== day.dayNumber)
    .sort((a, b) => Math.abs(a.dayNumber - day.dayNumber) - Math.abs(b.dayNumber - day.dayNumber))
    .map((d) => ({
      text: `Move to day ${d.dayNumber}${note}`,
      label: `Move ${activity.title} to day ${d.dayNumber}`,
      ops: [{ op: 'move_activity' as const, activityId: activity.id, toDayNumber: d.dayNumber }],
    }));
}

const compact = <T>(list: Array<T | null>): T[] => list.filter((item): item is T => item !== null);

/* Closed -------------------------------------------------------------- */

/** The calendar date and clock minute of a position on a day's timeline. */
function calendar(date: string, minutes: number): { date: string; minute: number } {
  return minutes >= MINUTES_PER_DAY && isValidDate(date)
    ? { date: addDays(date, 1), minute: minutes - MINUTES_PER_DAY }
    : { date, minute: minutes };
}

function isOpen(hours: OpeningHours, at: Located): boolean {
  const visit = calendar(at.day.date, at.start);
  return checkOpen(hours, visit.date, visit.minute, at.activity.durationMinutes).status === 'open';
}

/** When the place next takes a visit of this length: later that day, otherwise earlier. */
function openingFor(hours: OpeningHours, at: Located): number | null {
  if (!isValidDate(at.day.date)) return null;
  const visit = calendar(at.day.date, at.start);
  const length = at.activity.durationMinutes;
  const intervals = openIntervalsForDate(hours, visit.date);
  const later = intervals.find((i) => Math.max(i.startMin, visit.minute) + length <= i.endMin);
  const found = later
    ? Math.max(later.startMin, visit.minute)
    : (intervals.find((i) => i.startMin + length <= i.endMin)?.startMin ?? null);
  return found === null ? null : found + (at.start - visit.minute);
}

function closingTime(hours: OpeningHours | undefined, at: Located, message: string): number | null {
  if (hours && isValidDate(at.day.date)) {
    const visit = calendar(at.day.date, at.start);
    const check = checkOpen(hours, visit.date, visit.minute, at.activity.durationMinutes);
    if (check.closesAtMin !== undefined) return check.closesAtMin + (at.start - visit.minute);
  }
  const stated = tryParseTime(CLOSES_AT.exec(message)?.[1]);
  if (stated === null) return null;
  // "closes at 01:00" for an evening visit means the night after.
  return stated <= at.start && stated < 6 * 60 ? stated + MINUTES_PER_DAY : stated;
}

function closedChanges(context: FixContext, at: Located, warning: ActivityWarning): Fix[] {
  const { activity, day, index, start } = at;
  if (isFixedActivity(activity)) return [];
  const hours = activity.place ? context.hours?.[activity.place.id] : undefined;
  const opens = tryParseTime(OPENS_AT.exec(warning.message)?.[1]);
  const closes = closingTime(hours, at, warning.message);
  /** Without the hours, only what the warning states can be promised. */
  const accept = (trial: Trial) => {
    if (hours) return isOpen(hours, trial.at);
    if (opens !== null) return trial.at.start >= opens;
    return closes !== null && trial.at.end <= closes;
  };

  const candidates: Candidate[] = [];
  const open = hours ? openingFor(hours, at) : opens;
  if (open !== null && open !== start) {
    candidates.push(moveTo(activity, open, `Move to ${clock(open)}, when it is open`));
  }
  if (closes !== null && closes > 0) {
    const sooner = roundDown(closes - activity.durationMinutes);
    if (sooner < start && sooner >= earliestStart(day, index)) {
      candidates.push(moveTo(activity, sooner, `Start at ${clock(sooner)} instead`));
    }
    const length = closes - start;
    if (fits(length, activity)) {
      candidates.push(shorten(activity, length, `Shorten to ${formatDuration(length)}, until it closes`));
    }
  }
  // A new slot can only be vouched for with the hours in hand.
  if (hours) {
    candidates.push(...compact([swap(day, index, -1), swap(day, index, 1)]));
    candidates.push(...otherDays(context, at, ', when it is open'));
  }
  return proven(
    context,
    at,
    'closed',
    candidates.map((c) => ({ ...c, accept })),
  );
}

/* Overlaps and tight connections -------------------------------------- */

function clashChanges(context: FixContext, at: Located, warning: ActivityWarning): Fix[] {
  const { activity, day, index, start, end } = at;
  const previous = day.activities[index - 1];
  const starts = timelineStarts(day.activities);
  const previousStart = starts[index - 1];
  const travel = travelAfter(previous);
  const candidates: Candidate[] = [];

  const earliest = earliestStart(day, index);
  if (!staysPut(activity) && previous && earliest > start && earliest < MINUTES_PER_DAY + 5 * 60) {
    candidates.push(moveTo(activity, earliest, `Move to ${clock(earliest)}, after ${previous.title}`));
  }
  if (previous && !staysPut(previous) && previousStart !== null && previousStart !== undefined) {
    const length = roundDown(start - travel - previousStart);
    if (fits(length, previous)) {
      candidates.push(shorten(previous, length, `End ${previous.title} at ${clock(previousStart + length)}`));
    }
    const sooner = roundDown(start - travel - previous.durationMinutes);
    if (sooner < previousStart && sooner >= earliestStart(day, index - 1)) {
      candidates.push(moveTo(previous, sooner, `Start ${previous.title} at ${clock(sooner)}`));
    }
  }
  // Whatever else is in the way of a stop that cannot move has to move itself.
  if (staysPut(activity)) {
    day.activities.forEach((other, i) => {
      const otherStart = starts[i];
      if (other === activity || staysPut(other) || otherStart === null || otherStart === undefined) return;
      if (otherStart >= end || otherStart + other.durationMinutes <= start) return;
      const after = roundUpMinutes(end, 5);
      const before = roundDown(start - other.durationMinutes);
      if (after < MINUTES_PER_DAY) {
        candidates.push(moveTo(other, after, `Move ${other.title} to ${clock(after)}`));
      }
      if (before >= 0) candidates.push(moveTo(other, before, `Move ${other.title} to ${clock(before)}`));
    });
  }
  candidates.push(...compact([swap(day, index, -1), swap(day, index, 1)]));
  candidates.push(...otherDays(context, at, ''));
  return proven(context, at, warning.code, candidates);
}

/* The day window, arrival and departure ------------------------------- */

interface Window {
  from: number | null;
  until: number | null;
}

/** When stops on this day may start and have to be over. */
function windowFor(trip: Itinerary, day: DayPlan, preferences: TravelPreferences): Window {
  const numbers = trip.days.map((d) => d.dayNumber);
  const { arrival, departure } = trip.logistics;
  const opens = tryParseTime(preferences.dayStart);
  let from = opens;
  let until = dayEndMinutes(preferences.dayEnd, opens ?? 9 * 60);
  if (day.dayNumber === Math.min(...numbers)) {
    const landing = tryParseTime(normalizeTime(arrival.time));
    if (landing !== null) from = Math.max(from ?? 0, landing + ARRIVAL_BUFFER_MINUTES[arrival.type]);
  }
  if (day.dayNumber === Math.max(...numbers)) {
    const leaving = tryParseTime(normalizeTime(departure.time));
    if (leaving !== null) {
      const over = leaving - DEPARTURE_BUFFER_MINUTES[departure.type];
      until = Math.min(until ?? over, over);
    }
  }
  return { from, until };
}

/** The earliest a fix may newly put a stop on this day. */
function dayFloor(trip: Itinerary, day: DayPlan, preferences: TravelPreferences): number {
  const set = tryParseTime(preferences.dayStart) ?? EARLIEST_SENSIBLE;
  return Math.max(set, windowFor(trip, day, preferences).from ?? 0);
}

function windowChanges(context: FixContext, at: Located): Fix[] {
  const { activity, day, index, start, end } = at;
  const { from, until } = windowFor(context.trip, day, context.preferences);
  const latest = until ?? MINUTES_PER_DAY;
  const candidates: Candidate[] = [];
  if (!staysPut(activity)) {
    if (from !== null && start < from) {
      candidates.push(moveTo(activity, from, `Move to ${clock(from)}`));
    }
    if (end > latest) {
      const sooner = roundDown(latest - activity.durationMinutes);
      if (sooner < start && sooner >= Math.max(from ?? 0, earliestStart(day, index))) {
        candidates.push(moveTo(activity, sooner, `Start at ${clock(sooner)} instead`));
      }
      const length = latest - start;
      if (fits(length, activity)) {
        candidates.push(shorten(activity, length, `Shorten to ${formatDuration(length)}`));
      }
    }
  }
  candidates.push(...compact([swap(day, index, -1), swap(day, index, 1)]));
  candidates.push(...otherDays(context, at, ''));
  return proven(context, at, 'outside_day_window', candidates);
}

/* Long walks ----------------------------------------------------------- */

function farChanges(context: FixContext, at: Located): Fix[] {
  const { activity, day, index } = at;
  const previous = day.activities[index - 1];
  const candidates: Candidate[] = [];
  const chosen = getSelectedOption(previous?.leg);
  if (previous && chosen?.mode === 'walk') {
    const faster = previous.leg?.options
      .filter((o) => o.mode !== 'walk' && o.durationMinutes < chosen.durationMinutes)
      .sort((a, b) => a.durationMinutes - b.durationMinutes)[0];
    if (faster) {
      candidates.push({
        text: `Go by ${faster.label.toLowerCase()}, ${formatDuration(faster.durationMinutes)}`,
        label: `Travel to ${activity.title} by ${faster.label.toLowerCase()}`,
        ops: [
          { op: 'update_activity', activityId: previous.id, patch: { selectedTransportOptionId: faster.id } },
        ],
      });
    }
  }
  // Trading places only counts when the day gets shorter, not when the walk just moves elsewhere.
  const shorter = (trial: Trial) => dayDistance(trial.at.day) < dayDistance(day) - 100;
  candidates.push(
    ...compact([swap(day, index, -1), swap(day, index, 1)]).map((c) => ({ ...c, accept: shorter })),
  );
  return proven(context, at, 'far_from_previous', candidates);
}

/* ---------------------------------------------------------------------- */

const alternatives = (activity: Activity, text = 'Find an alternative', hint?: string): Fix => ({
  kind: 'alternatives',
  text,
  activityId: activity.id,
  ...(hint ? { hint } : {}),
});

/** Advice about a day or the whole trip is something to re-plan, not one edit. */
function tripFixes({ warning }: Finding, context: FixContext): Fix[] {
  if (warning.code === 'over_budget') {
    return [
      { kind: 'budget', text: 'Open the budget' },
      ...(context.canPlan
        ? [
            {
              kind: 'replan' as const,
              text: 'Re-plan to spend less',
              instruction: 'Make the plan cheaper so that it fits the budget.',
            },
          ]
        : []),
    ];
  }
  if (!context.canPlan) return [];
  const pace = /^Day (\d+) has \d+ stops/.exec(warning.message);
  if (pace) {
    return [
      {
        kind: 'replan',
        text: `Slow down day ${pace[1]}`,
        dayNumber: Number(pace[1]),
        instruction: 'Slower pace, with fewer stops and more time at each.',
      },
    ];
  }
  const meal = /^Day (\d+) leaves no time for (lunch|dinner)/.exec(warning.message);
  if (meal) {
    return [
      {
        kind: 'replan',
        text: `Make time for ${meal[2]}`,
        dayNumber: Number(meal[1]),
        instruction: `Leave time for ${meal[2]} and add a place to eat.`,
      },
    ];
  }
  return [];
}

export function fixesFor(finding: Finding, context: FixContext): Fix[] {
  const { warning, activityId } = finding;
  if (activityId === undefined) return tripFixes(finding, context);
  const at = locate(context.trip, activityId);
  if (!at) return [];
  const { activity } = at;
  const swapOut = context.canPlan ? [alternatives(activity)] : [];
  const details: Fix = { kind: 'details', text: 'Check the place', activityId };

  switch (warning.code) {
    case 'closed': {
      if (!PERMANENT.test(warning.message)) return [...closedChanges(context, at, warning), ...swapOut];
      if (isFixedActivity(activity) || activity.isMandatory === true) return swapOut;
      // A place that is gone can always be taken out, with or without a model to suggest another.
      const remove: Fix = {
        kind: 'apply',
        text: 'Remove from the day',
        label: `Remove ${activity.title}`,
        ops: [{ op: 'remove_activity', activityId }],
        alsoMoves: [],
      };
      return [...swapOut, remove];
    }
    case 'overlap':
    case 'tight_connection':
    case 'locked_conflict':
      return clashChanges(context, at, warning);
    case 'outside_day_window':
      return windowChanges(context, at);
    case 'far_from_previous':
      return [
        ...farChanges(context, at),
        ...(context.canPlan ? [alternatives(activity, 'Find something closer', 'closer')] : []),
      ];
    case 'weather':
      return context.canPlan ? [alternatives(activity, 'Find an indoor alternative', 'indoors')] : [];
    case 'unverified_place':
      return [details, ...swapOut];
    case 'hours_unknown':
      return [{ ...details, text: 'Check opening hours' }];
    case 'booking_recommended':
      return [{ ...details, text: 'Booking options' }];
    default:
      return [];
  }
}
