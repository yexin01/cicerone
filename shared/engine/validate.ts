/**
 * Feasibility checks for a whole itinerary: timing, opening hours, distances, budget and pace.
 *
 * The contract has no dedicated codes for day-level advice, so an overfull day for the chosen pace
 * is reported as `outside_day_window` and a missing meal break as `tight_connection`, both `info`
 * and both in `trip`, never on an activity.
 */

import type {
  Activity,
  ActivityType,
  ActivityWarning,
  ActivityWarningCode,
  DayPlan,
  Itinerary,
  OpeningHours,
  TransferType,
  TravelPreferences,
  TripLogistics,
} from '../schemas.ts';
import { formatDistance, formatDuration, formatMoney } from '../format.ts';
import { mergePreferences, paceSettings } from '../personalization.ts';
import { computeBudget } from './budget.ts';
import { estimateTravel, haversineMeters } from './geo.ts';
import { checkOpen, openIntervalsForDate } from './hours.ts';
import { SIGHTS_CLOSE, SMALL_HOURS_END, lostToClosing, quoted, timelineStarts } from './internal.ts';
import { DEFAULT_DAY_START, dayEndMinutes, findFreeSlots } from './schedule.ts';
import {
  MINUTES_PER_DAY,
  addDays,
  formatDate,
  formatTime,
  isValidDate,
  normalizeTime,
  parseTime,
  tryParseTime,
} from './time.ts';
import { getSelectedOption, walkLimitMinutes } from './transport.ts';

export interface ValidationContext {
  /**
   * Opening hours by `activity.place.id`. Where none are given, a `closed` warning already on the
   * activity (verified earlier) is carried forward rather than lost, as is a doubt about its place.
   */
  hoursByPlaceId?: Record<string, OpeningHours | undefined>;
  /** Overrides `itinerary.preferences` field by field. */
  preferences?: TravelPreferences;
  /** Local date and time at the destination; days before `now.date` are not checked. */
  now?: { date: string; time: string };
  /**
   * What was found on each day, kept by whoever checks many versions of one plan: a day that is still
   * the same object is not checked again. Only for versions that differ in nothing but their days, with
   * the same context.
   */
  checked?: WeakMap<DayPlan, DayFindings>;
}

type WarningsByActivity = Record<string, ActivityWarning[]>;

export interface DayFindings {
  byActivity: WarningsByActivity;
  advice: ActivityWarning[];
}

export interface ValidationResult {
  byActivity: WarningsByActivity;
  trip: ActivityWarning[];
  /** 0..100, 100 = no problems found. */
  score: number;
}

/** Codes computed here; `mergeWarnings` replaces these and leaves all others alone. */
export const ENGINE_WARNING_CODES: ReadonlySet<ActivityWarningCode> = new Set<ActivityWarningCode>([
  'closed',
  'hours_unknown',
  'tight_connection',
  'overlap',
  'outside_day_window',
  'unverified_place',
  'far_from_previous',
  'over_budget',
  'locked_conflict',
]);

/** Time needed to get from the arrival point into the day. */
export const ARRIVAL_BUFFER_MINUTES: Readonly<Record<TransferType, number>> = {
  flight: 60,
  train: 20,
  bus: 20,
  car: 15,
};
/** How long before departure the last activity should be over, including getting there. */
export const DEPARTURE_BUFFER_MINUTES: Readonly<Record<TransferType, number>> = {
  flight: 180,
  train: 45,
  bus: 30,
  car: 15,
};

/**
 * When this day's last stop has to be over because of the journey home, and when that leaves, in
 * minutes of the day. A departure in the small hours belongs to the evening before it.
 */
export function departureLimit(
  { departure }: TripLogistics,
  dayNumber: number,
  dayNumbers: readonly number[],
): { over: number; leaving: number } | null {
  const time = tryParseTime(normalizeTime(departure.time));
  if (time === null) return null;
  const last = Math.max(...dayNumbers);
  const before = Math.max(...dayNumbers.filter((n) => n < last));
  const buffer = DEPARTURE_BUFFER_MINUTES[departure.type];
  // with no evening before it in the trip, the night after the only day is meant
  const evening = time < SMALL_HOURS_END && dayNumber === (Number.isFinite(before) ? before : last);
  if (evening) return { over: time + MINUTES_PER_DAY - buffer, leaving: time + MINUTES_PER_DAY };
  return dayNumber === last ? { over: time - buffer, leaving: time } : null;
}

/** Activities that are not the planner's choice of venue, so venue checks do not apply. */
const STRUCTURAL_TYPES: ReadonlySet<ActivityType> = new Set<ActivityType>([
  'blocked',
  'logistics',
  'transport',
]);
const HOURS_MATTER: ReadonlySet<ActivityType> = new Set<ActivityType>([
  'culture',
  'food',
  'shopping',
  'nightlife',
]);
const VENUE_TYPES: ReadonlySet<ActivityType> = new Set<ActivityType>([
  'culture',
  'food',
  'nature',
  'shopping',
  'nightlife',
]);

/** Walks beyond this are flagged when the traveler set no limit of their own. */
const WARN_WALK_MINUTES = 30;
/** Without any leg, only a very long hop is worth mentioning. */
const FAR_HOP_METERS = 8000;

const SEVERITY_RANK = { info: 0, warn: 1, error: 2 } as const;
const ROUTED_SOURCES = new Set(['google', 'osrm', 'valhalla']);

type Warn = (id: string, warning: ActivityWarning) => void;

interface Timed {
  activity: Activity;
  start: number;
  end: number;
}

/** Aligned with the day's list; `start` and `end` run past 1440 for past-midnight stops. */
function timedDay(activities: Activity[]): Array<Timed | null> {
  const starts = timelineStarts(activities);
  return activities.map((activity, i) => {
    const start = starts[i] ?? null;
    return start === null ? null : { activity, start, end: start + activity.durationMinutes };
  });
}

const isFixed = (a: Activity) => a.isLocked || a.type === 'blocked';

const clock = (minutes: number) => formatTime(minutes % MINUTES_PER_DAY);

/** Overlaps across the whole day, in time order, so a long visit is compared with everything in it. */
function checkOverlaps(items: Timed[], warn: Warn): void {
  let latest: Timed | null = null;
  for (const current of [...items].sort((a, b) => a.start - b.start)) {
    if (current.activity.durationMinutes === 0) continue;
    if (latest && latest.end > current.start) {
      const message = `${quoted(current.activity.title)} starts at ${clock(current.start)} while ${quoted(latest.activity.title)} runs until ${clock(latest.end)}.`;
      warn(current.activity.id, { code: 'overlap', severity: 'error', message });
      const fixed = isFixed(current.activity) ? current : isFixed(latest.activity) ? latest : null;
      if (fixed) warn(fixed.activity.id, { code: 'locked_conflict', severity: 'error', message });
    }
    if (!latest || current.end > latest.end) latest = current;
  }
}

/** Checks between neighbours in the list, which is what a leg connects. */
function checkConnections(
  activities: Activity[],
  times: Array<Timed | null>,
  prefs: TravelPreferences,
  warn: Warn,
): void {
  const walkLimit = walkLimitMinutes(prefs, WARN_WALK_MINUTES);
  for (let i = 1; i < activities.length; i++) {
    const previous = activities[i - 1]!;
    const current = activities[i]!;
    const before = times[i - 1];
    const after = times[i];
    const option = getSelectedOption(previous.leg);

    if (option && before && after) {
      const gap = after.start - before.end;
      const needed = Math.ceil(option.durationMinutes);
      // A negative gap is an overlap and already reported.
      if (gap >= 0 && gap < needed) {
        const journey = `${formatDuration(needed)} by ${option.label} from ${quoted(previous.title)}`;
        const message = `Only ${formatDuration(gap)} to reach ${quoted(current.title)} at ${clock(after.start)}, but it takes ${journey}.`;
        warn(current.id, {
          code: isFixed(current) ? 'locked_conflict' : 'tight_connection',
          severity: 'warn',
          message,
        });
      }
    }

    if (STRUCTURAL_TYPES.has(previous.type) || STRUCTURAL_TYPES.has(current.type)) continue;
    const hop =
      previous.coordinates && current.coordinates
        ? haversineMeters(previous.coordinates, current.coordinates)
        : null;
    if (option?.mode === 'walk') {
      // Router durations are trusted; guessed ones are sanity-checked against the map distance.
      const floor =
        hop !== null && !ROUTED_SOURCES.has(option.source) ? estimateTravel('walk', hop).durationMinutes : 0;
      const minutes = Math.ceil(Math.max(option.durationMinutes, floor));
      if (minutes > walkLimit) {
        warn(current.id, {
          code: 'far_from_previous',
          severity: 'warn',
          message: `The walk from ${quoted(previous.title)} to ${quoted(current.title)} is about ${formatDuration(minutes)}, more than your ${formatDuration(walkLimit)} limit.`,
        });
      }
    } else if (!option && hop !== null && hop > FAR_HOP_METERS) {
      warn(current.id, {
        code: 'far_from_previous',
        severity: 'info',
        message: `${quoted(current.title)} is ${formatDistance(hop)} from ${quoted(previous.title)}; check how you will get there.`,
      });
    }
  }
}

/** Arrival on the first day and departure on the last one. */
function checkTravelDays(itinerary: Itinerary, day: DayPlan, items: Timed[], warn: Warn): void {
  const numbers = itinerary.days.map((d) => d.dayNumber);
  const { arrival, departure } = itinerary.logistics;
  const arrivalAt = day.dayNumber === Math.min(...numbers) ? normalizeTime(arrival.time) : null;
  const home = departureLimit(itinerary.logistics, day.dayNumber, numbers);

  for (const { activity, start, end } of items) {
    if (STRUCTURAL_TYPES.has(activity.type)) continue;
    if (arrivalAt) {
      const landing = parseTime(arrivalAt);
      const buffer = ARRIVAL_BUFFER_MINUTES[arrival.type];
      if (start < landing + buffer) {
        warn(activity.id, {
          code: 'outside_day_window',
          severity: start < landing ? 'error' : 'warn',
          message: `${quoted(activity.title)} at ${clock(start)} is too early: you arrive by ${arrival.type} at ${arrivalAt} and need about ${formatDuration(buffer)} to get going.`,
        });
      }
    }
    if (home && end > home.over) {
      warn(activity.id, {
        code: 'outside_day_window',
        severity: end > home.leaving ? 'error' : 'warn',
        message: `${quoted(activity.title)} ends at ${clock(end)}, too close to your ${departure.type} at ${clock(home.leaving)}; allow about ${formatDuration(home.leaving - home.over)}.`,
      });
    }
  }
}

function checkDayWindow(items: Timed[], prefs: TravelPreferences, warn: Warn): void {
  const opens = tryParseTime(prefs.dayStart);
  // A day end of 01:00 means the next morning, whether or not a day start says so.
  const closes = dayEndMinutes(prefs.dayEnd, opens ?? parseTime(DEFAULT_DAY_START));
  for (const { activity, start, end } of items) {
    if (STRUCTURAL_TYPES.has(activity.type)) continue;
    // Late finishes are expected of a night out.
    const severity = activity.type === 'nightlife' ? 'info' : 'warn';
    let message: string | null = null;
    if (opens !== null && start < opens) {
      message = `${quoted(activity.title)} starts at ${clock(start)}, before your day begins at ${prefs.dayStart}.`;
    } else if (closes !== null && end > closes) {
      message = `${quoted(activity.title)} ends at ${clock(end)}, after your day ends at ${prefs.dayEnd}.`;
    } else if (closes === null && end > MINUTES_PER_DAY) {
      message = `${quoted(activity.title)} runs past midnight.`;
    }
    if (message) warn(activity.id, { code: 'outside_day_window', severity, message });
  }
}

function checkHours(
  date: string,
  items: Timed[],
  hoursByPlaceId: Record<string, OpeningHours | undefined> | undefined,
  warn: Warn,
): void {
  if (!isValidDate(date)) return;
  for (const { activity, start: timelineStart, end } of items) {
    // Past midnight the visit belongs to the next calendar day.
    const nextDay = timelineStart >= MINUTES_PER_DAY;
    const visitDate = nextDay ? addDays(date, 1) : date;
    const start = nextDay ? timelineStart - MINUTES_PER_DAY : timelineStart;
    const weekday = formatDate(visitDate, 'en-US', { weekday: 'long' });
    const id = activity.place?.id;
    const hours =
      id !== undefined && hoursByPlaceId && Object.hasOwn(hoursByPlaceId, id)
        ? hoursByPlaceId[id]
        : undefined;
    if (!hours) {
      const known = activity.warnings?.find((w) => w.code === 'closed');
      if (known) warn(activity.id, known);
    }
    if (STRUCTURAL_TYPES.has(activity.type) || id === undefined || !hoursByPlaceId) continue;
    const name = quoted(activity.title);
    if (!hours) {
      if (HOURS_MATTER.has(activity.type) && !activity.warnings?.some((w) => w.code === 'closed')) {
        const late = lostToClosing(activity, timelineStart) > 0;
        const unknown = `Opening hours for ${name} are unknown`;
        warn(activity.id, {
          code: 'hours_unknown',
          severity: 'info',
          message: late
            ? `${unknown}, and many sights close by ${clock(SIGHTS_CLOSE)}: check before you go.`
            : `${unknown}; check before you go.`,
        });
      }
      continue;
    }
    const check = checkOpen(hours, visitDate, start, activity.durationMinutes);
    if (check.status === 'closed') {
      let detail = ` at ${clock(start)} on ${weekday}`;
      if (openIntervalsForDate(hours, visitDate).length === 0) detail = ` on ${weekday}`;
      else if (check.opensAtMin !== undefined) detail += `; it opens at ${clock(check.opensAtMin)}`;
      else if (check.closesAtMin !== undefined) detail += `; it closes at ${clock(check.closesAtMin)}`;
      warn(activity.id, { code: 'closed', severity: 'error', message: `${name} is closed${detail}.` });
    } else if (check.status === 'partial' && check.closesAtMin !== undefined) {
      warn(activity.id, {
        code: 'closed',
        severity: 'warn',
        message: `${name} closes at ${clock(check.closesAtMin)} on ${weekday}, before your visit ends at ${clock(end)}.`,
      });
    }
  }
}

function checkVenues(activities: Activity[], warn: Warn): void {
  for (const activity of activities) {
    if (activity.verification === 'verified') continue;
    // "looked for and not found" or "maybe another one" was said by a check; a note on a stop without
    // a place is this one's own
    const known = activity.warnings?.find((w) => w.code === 'unverified_place');
    if (known && (activity.place || known.severity !== 'info')) {
      warn(activity.id, known);
      continue;
    }
    if (!VENUE_TYPES.has(activity.type) || activity.place) continue;
    warn(activity.id, {
      code: 'unverified_place',
      severity: 'info',
      message: `${quoted(activity.title)} has not been matched to a real place yet.`,
    });
  }
}

/** Day-level advice: too many stops for the pace, or no room to eat on a full day. */
function dayAdvice(day: DayPlan, items: Timed[], prefs: TravelPreferences): ActivityWarning[] {
  const advice: ActivityWarning[] = [];
  const stops = day.activities.filter((a) => !STRUCTURAL_TYPES.has(a.type)).length;
  if (prefs.pace) {
    const { maxActivitiesPerDay, label } = paceSettings(prefs.pace);
    if (stops > maxActivitiesPerDay) {
      advice.push({
        code: 'outside_day_window',
        severity: 'info',
        message: `Day ${day.dayNumber} has ${stops} stops; a ${label.toLowerCase()} pace suggests at most ${maxActivitiesPerDay}.`,
      });
    }
  }
  if (items.length === 0) return advice;

  const first = Math.min(...items.map((i) => i.start));
  const last = Math.max(...items.map((i) => i.end));
  const meals = [
    { name: 'lunch', from: '11:30', to: '15:00', applies: first <= 11 * 60 && last >= 15 * 60 },
    { name: 'dinner', from: '18:00', to: '21:30', applies: first <= 17 * 60 && last >= 21 * 60 },
  ];
  for (const meal of meals) {
    if (!meal.applies) continue;
    const eats = items.some(
      (i) => i.activity.type === 'food' && i.start < parseTime(meal.to) && i.end > parseTime(meal.from),
    );
    if (eats || findFreeSlots(day, { dayStart: meal.from, dayEnd: meal.to, minMinutes: 45 }).length > 0)
      continue;
    advice.push({
      code: 'tight_connection',
      severity: 'info',
      message: `Day ${day.dayNumber} leaves no time for ${meal.name} between ${meal.from} and ${meal.to}.`,
    });
  }
  return advice;
}

function healthScore(warnings: ActivityWarning[], days: number): number {
  const count = (severity: ActivityWarning['severity']) =>
    warnings.filter((w) => w.severity === severity).length;
  // Notes alone can never cost more than 10 points; longer trips dilute individual problems.
  const penalty = count('error') * 15 + count('warn') * 6 + Math.min(10, count('info'));
  return Math.max(0, Math.round(100 - penalty / Math.max(1, Math.sqrt(days / 3))));
}

/** One warning per code and activity: the most severe, first found on a tie. */
const warnInto =
  (byActivity: WarningsByActivity): Warn =>
  (id, warning) => {
    const list = Object.hasOwn(byActivity, id) ? byActivity[id]! : (byActivity[id] = []);
    const existing = list.findIndex((w) => w.code === warning.code);
    if (existing === -1) list.push(warning);
    else if (SEVERITY_RANK[warning.severity] > SEVERITY_RANK[list[existing]!.severity])
      list[existing] = warning;
  };

function checkDay(
  itinerary: Itinerary,
  day: DayPlan,
  prefs: TravelPreferences,
  hoursByPlaceId: ValidationContext['hoursByPlaceId'],
): DayFindings {
  const byActivity: WarningsByActivity = {};
  const warn = warnInto(byActivity);
  const times = timedDay(day.activities);
  const items = times.filter((t): t is Timed => t !== null);
  checkOverlaps(items, warn);
  checkConnections(day.activities, times, prefs, warn);
  checkTravelDays(itinerary, day, items, warn);
  checkDayWindow(items, prefs, warn);
  checkHours(day.date, items, hoursByPlaceId, warn);
  checkVenues(day.activities, warn);
  return { byActivity, advice: dayAdvice(day, items, prefs) };
}

export function validateItinerary(itinerary: Itinerary, ctx: ValidationContext = {}): ValidationResult {
  const prefs = mergePreferences(itinerary.preferences, ctx.preferences);
  const byActivity: WarningsByActivity = {};
  const warn = warnInto(byActivity);
  const trip: ActivityWarning[] = [];

  for (const day of itinerary.days) {
    if (ctx.now && day.date < ctx.now.date) continue;
    const found = ctx.checked?.get(day) ?? checkDay(itinerary, day, prefs, ctx.hoursByPlaceId);
    ctx.checked?.set(day, found);
    for (const [id, warnings] of Object.entries(found.byActivity)) for (const w of warnings) warn(id, w);
    trip.push(...found.advice);
  }

  const budget = computeBudget(itinerary);
  // These sentences are English and compared across server and browser, so no host locale.
  const money = (amount: number) => formatMoney(amount, budget.currency, 'en-US');
  if (budget.overBudget) {
    trip.unshift({
      code: 'over_budget',
      severity: 'warn',
      message: `The plan costs about ${money(budget.total)}, ${money(-budget.remaining)} over your ${money(itinerary.totalBudget)} budget.`,
    });
  }

  const all = [...trip, ...Object.values(byActivity).flat()];
  return { byActivity, trip, score: healthScore(all, itinerary.days.length) };
}

const sameWarnings = (a: ActivityWarning[], b: ActivityWarning[]) =>
  a.length === b.length &&
  a.every((w, i) => w.code === b[i]?.code && w.severity === b[i]?.severity && w.message === b[i]?.message);

/** Writes a validation result onto the activities, keeping warnings the engine does not own. */
export function mergeWarnings(itinerary: Itinerary, result: ValidationResult): Itinerary {
  let changed = false;
  const days = itinerary.days.map((day) => {
    let dayChanged = false;
    const activities = day.activities.map((activity) => {
      const current = activity.warnings ?? [];
      const found = Object.hasOwn(result.byActivity, activity.id)
        ? (result.byActivity[activity.id] ?? [])
        : [];
      const next = [...current.filter((w) => !ENGINE_WARNING_CODES.has(w.code)), ...found];
      if (sameWarnings(current, next)) return activity;
      dayChanged = true;
      const updated: Activity = { ...activity };
      if (next.length > 0) updated.warnings = next;
      else delete updated.warnings;
      return updated;
    });
    if (!dayChanged) return day;
    changed = true;
    return { ...day, activities };
  });
  return changed ? { ...itinerary, days } : itinerary;
}
