/**
 * The reducer behind every edit: manual changes, undo/redo and the agent's proposals.
 *
 * How edited days are rescheduled (when `retime` is on): an edit never moves anything that comes
 * before it; a time the operation asked for is honoured as the earliest start; meals, nights out,
 * what is meant for the evening, what the traveler gave a time, transfers and logistics are never
 * pulled earlier than they were; everything else after the edit starts as early as `retimeDay` allows.
 * A day that begins in the small hours keeps its gaps, so that the daytime is not pulled into the night.
 */

import { ItineraryOpSchema } from '../ops.ts';
import type { ActivityPatch, ItineraryOp, NewActivity } from '../ops.ts';
import type { Activity, ActivityType, DayPlan, Itinerary, TravelPreferences } from '../schemas.ts';
import { countLabel, formatDuration, formatMoney } from '../format.ts';
import { newId } from '../id.ts';
import { mergePreferences } from '../personalization.ts';
import { haversineMeters } from './geo.ts';
import {
  SMALL_HOURS_END,
  clearStaleLegs,
  dinnerIndex,
  indexByTime,
  isFreeByDay,
  isTimeBound,
  nextActivityIds,
  quoted,
  timelineStarts,
} from './internal.ts';
import { isFixedActivity, retimeDay, slotOnDay } from './schedule.ts';
import {
  MINUTES_PER_DAY,
  addDays,
  formatDate,
  formatTime,
  isValidDate,
  normalizeTime,
  roundUpMinutes,
  tryParseTime,
} from './time.ts';
import { UNKNOWN_LEG_MINUTES, legMinutes } from './transport.ts';
import { ARRIVAL_BUFFER_MINUTES, ENGINE_WARNING_CODES } from './validate.ts';

export interface ApplyOpsOptions {
  /** For AI proposals: refuse to move, remove, replace or re-time locked and blocked activities. */
  respectLocks?: boolean;
  /** Reschedule edited days. Default true. */
  retime?: boolean;
  newId?: () => string;
  preferences?: TravelPreferences;
  /** ISO timestamp to record as `updatedAt`; omitted, the reducer stays clock-free. */
  now?: string;
}

export interface ApplyOpsResult {
  itinerary: Itinerary;
  changedDayNumbers: number[];
  applied: number;
  errors: Array<{ index: number; message: string }>;
}

/** Edits to a locked activity that change neither what, where nor when. */
const HARMLESS_ON_LOCKED: ReadonlySet<string> = new Set([
  'userNotes',
  'feedback',
  'actualCost',
  'selectedTransportOptionId',
  'tips',
  'why',
  'links',
  'tags',
]);

/** Coordinates further apart than this are a different place. */
const SAME_PLACE_METERS = 200;

class OpError extends Error {}

interface DayState {
  source: DayPlan;
  plan: DayPlan;
  activities: Activity[];
  touched: boolean;
  reschedule: boolean;
  /** Start times the operations asked for. */
  requested: Map<string, string>;
  /** Activities whose position an operation chose. */
  displaced: Set<string>;
  /** Activities whose duration, place or journey changed: what follows them must be rescheduled. */
  altered: Set<string>;
}

/** An activity as it was before the batch, with its place on that day's timeline. */
interface Original {
  activity: Activity;
  start: number;
}

interface State {
  trip: Itinerary;
  days: DayState[];
  relocated: Set<string>;
  /** Created by this batch, even where the id is one that an earlier operation removed. */
  added: Set<string>;
  tripChanged: boolean;
  options: ApplyOpsOptions;
}

const dayState = (day: DayPlan): DayState => ({
  source: day,
  plan: day,
  activities: day.activities,
  touched: false,
  reschedule: false,
  requested: new Map(),
  displaced: new Set(),
  altered: new Set(),
});

const isProtected = (activity: Activity) => activity.isLocked || activity.type === 'blocked';

function findDay(state: State, dayNumber: number): DayState {
  const day = state.days.find((d) => d.plan.dayNumber === dayNumber);
  if (!day) throw new OpError(`Day ${dayNumber} does not exist.`);
  return day;
}

function findActivity(state: State, id: string): { day: DayState; index: number; activity: Activity } {
  for (const day of state.days) {
    const index = day.activities.findIndex((a) => a.id === id);
    const activity = day.activities[index];
    if (activity) return { day, index, activity };
  }
  throw new OpError('That activity is no longer in the trip.');
}

function requireUnlocked(state: State, activity: Activity, action: string): void {
  if (state.options.respectLocks && isProtected(activity)) {
    throw new OpError(`${quoted(activity.title)} is locked, so it cannot be ${action}.`);
  }
}

/** A must-do may be rescheduled by a proposal, but it has to stay in the trip. */
function requireOptional(state: State, activity: Activity, action: string): void {
  if (state.options.respectLocks && activity.isMandatory) {
    throw new OpError(`${quoted(activity.title)} is marked as a must-do, so it cannot be ${action}.`);
  }
}

function idExists(state: State, id: string): boolean {
  return state.days.some((d) => d.activities.some((a) => a.id === id));
}

function touch(day: DayState, reschedule = true): void {
  day.touched = true;
  day.reschedule ||= reschedule;
}

const timeOf = (activity: Activity) => tryParseTime(activity.time) ?? 0;

const preferredDayStart = (state: State) =>
  mergePreferences(state.trip.preferences, state.options.preferences).dayStart;

/**
 * Feasibility warnings describe one slot at one place; once either changes they are stale. What is
 * said about the weather holds for all of a day at that place, and a doubt about the place whenever.
 */
function dropStaleWarnings(
  activity: Activity,
  date: string,
  before: { activity: Activity; date: string } | undefined,
): Activity {
  if (!before || !activity.warnings) return activity;
  const old = before.activity;
  const samePlace = activity.place?.id === old.place?.id;
  const sameDay = samePlace && date === before.date;
  if (sameDay && activity.time === old.time && activity.durationMinutes === old.durationMinutes) {
    return activity;
  }
  const kept = activity.warnings.filter(({ code }) => {
    if (code === 'unverified_place') return samePlace;
    return !ENGINE_WARNING_CODES.has(code) && (sameDay || code !== 'weather');
  });
  if (kept.length === activity.warnings.length) return activity;
  const next = { ...activity };
  if (kept.length > 0) next.warnings = kept;
  else delete next.warnings;
  return next;
}

/**
 * Where a new stop goes when the operation names neither a position nor a time: a night out at the end,
 * everything else ahead of any past-midnight stops, and a sight ahead of dinner, unless the table is
 * booked and there is no time left before it.
 */
function appendIndex(state: State, day: DayState, added: NewActivity): number {
  const { activities } = day;
  if (added.type === 'nightlife') return activities.length;
  const dinner = isTimeBound(added) ? -1 : dinnerIndex(activities);
  const table = activities[dinner];
  if (table) {
    const start = tryParseTime(provisionalTime(state, day, dinner, added.type)) ?? 0;
    const there = start + added.durationMinutes + UNKNOWN_LEG_MINUTES;
    if (!isFixedActivity(table) || there <= timeOf(table)) return dinner;
  }
  const tail = timelineStarts(activities).findIndex((start) => (start ?? 0) >= MINUTES_PER_DAY);
  return tail === -1 ? activities.length : tail;
}

function buildActivity(data: NewActivity, id: string, time: string): Activity {
  return {
    ...data,
    id,
    time,
    description: data.description ?? '',
    location: data.location ?? '',
    estimatedCost: data.estimatedCost ?? 0,
    isLocked: data.isLocked ?? false,
    feedback: 'neutral',
    verification: data.place ? (data.verification ?? 'verified') : 'unverified',
  };
}

/** When a day without stops begins: at the usual hour, or later if the traveler is only then there. */
function emptyDayStart(state: State, day: DayState): string | undefined {
  const usual = preferredDayStart(state);
  const { arrival } = state.trip.logistics;
  const landing = tryParseTime(normalizeTime(arrival.time));
  const isFirst = state.days.every((d) => d.plan.dayNumber >= day.plan.dayNumber);
  if (landing === null || !isFirst) return usual;
  const ready = landing + ARRIVAL_BUFFER_MINUTES[arrival.type];
  const later = ready > (tryParseTime(usual) ?? 9 * 60) && ready < MINUTES_PER_DAY;
  return later ? formatTime(ready) : usual;
}

/** A plausible provisional time for an activity the scheduler has yet to place. */
function provisionalTime(state: State, day: DayState, index: number, type: ActivityType): string {
  const { activities } = day;
  const previous = activities[index - 1];
  if (previous)
    return formatTime(roundUpMinutes(timeOf(previous) + previous.durationMinutes + legMinutes(previous), 5));
  const [first] = activities;
  if (first && (type === 'nightlife' || !isFreeByDay(activities))) return first.time;
  return emptyDayStart(state, day) ?? '09:00';
}

function addActivity(state: State, op: Extract<ItineraryOp, { op: 'add_activity' }>): void {
  const day = findDay(state, op.dayNumber);
  // A blank id would make the whole itinerary invalid; models do send them.
  const proposed = op.activityId?.trim() ? op.activityId : undefined;
  if (proposed !== undefined && idExists(state, proposed)) {
    throw new OpError(`An activity with id ${proposed} already exists.`);
  }
  const list = day.activities;
  let index = appendIndex(state, day, op.activity);
  if (op.afterActivityId !== undefined) {
    const after = list.findIndex((a) => a.id === op.afterActivityId);
    if (after === -1) throw new OpError(`The activity to insert after is not on day ${op.dayNumber}.`);
    index = after + 1;
  } else if (op.index !== undefined) {
    index = Math.min(op.index, list.length);
  } else if (op.activity.time !== undefined) {
    index = indexByTime(list, op.activity.time, op.activity.type);
  }

  const generate = state.options.newId ?? (() => newId('act'));
  let id = proposed ?? generate();
  for (let attempt = 0; proposed === undefined && idExists(state, id) && attempt < 5; attempt++)
    id = generate();
  if (idExists(state, id)) throw new OpError('Could not create a unique id for the new activity.');

  const time = op.activity.time ?? provisionalTime(state, day, index, op.activity.type);
  const activity = buildActivity(op.activity, id, time);
  day.activities = [...list.slice(0, index), activity, ...list.slice(index)];
  day.displaced.add(id);
  state.added.add(id);
  if (op.activity.time !== undefined) day.requested.set(id, op.activity.time);
  touch(day);
}

function removeActivity(state: State, op: Extract<ItineraryOp, { op: 'remove_activity' }>): void {
  const { day, activity } = findActivity(state, op.activityId);
  requireUnlocked(state, activity, 'removed');
  requireOptional(state, activity, 'removed');
  day.activities = day.activities.filter((a) => a !== activity);
  day.requested.delete(activity.id);
  // Should the id come back, a leg into it must not survive.
  state.relocated.add(activity.id);
  touch(day);
}

/** Structural equality: stored JSON does not keep its key order. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every((key) => sameValue(left[key], right[key]));
}

/** Changes the requested start time, moving the activity if its position no longer fits. */
function retimeRequest(day: DayState, id: string, time: string): void {
  const index = day.activities.findIndex((a) => a.id === id);
  const activity = day.activities[index];
  if (!activity) return;
  const others = day.activities.filter((a) => a.id !== id);
  const starts = timelineStarts(day.activities);
  const minutes = starts[index] ?? 0;
  // A late stop belongs after the evening even where the start of the list would not contradict it.
  const lateNight =
    activity.type === 'nightlife' &&
    minutes < SMALL_HOURS_END &&
    indexByTime(others, time, 'nightlife') > index;
  if (lateNight || (starts[index - 1] ?? 0) > minutes || (starts[index + 1] ?? Infinity) < minutes) {
    others.splice(indexByTime(others, time, activity.type), 0, activity);
    day.activities = others;
    day.displaced.add(id);
  }
  day.requested.set(id, time);
  day.altered.add(id);
}

function updateActivity(state: State, op: Extract<ItineraryOp, { op: 'update_activity' }>): void {
  const { day, activity } = findActivity(state, op.activityId);
  const current = activity as Activity & Partial<ActivityPatch>;
  const changes = Object.fromEntries(
    Object.entries(op.patch).filter(([key, value]) => {
      if (value === undefined) return false;
      if (key === 'actualCost' && value === null) return activity.actualCost !== undefined;
      if (key === 'selectedTransportOptionId') return value !== activity.leg?.selectedOptionId;
      return !sameValue(value, current[key as keyof ActivityPatch]);
    }),
  ) as ActivityPatch;
  const keys = Object.keys(changes);
  // A restated start time is still a request: rescheduling must not pull the stop earlier.
  const holdRestatedTime = () => {
    if (op.patch.time !== undefined && changes.time === undefined) {
      day.requested.set(activity.id, activity.time);
    }
  };
  if (keys.length === 0) return holdRestatedTime();

  if (state.options.respectLocks && isProtected(activity)) {
    if (keys.some((key) => !HARMLESS_ON_LOCKED.has(key))) {
      throw new OpError(`${quoted(activity.title)} is locked, so only its notes and feedback can change.`);
    }
  }

  if (state.options.respectLocks && activity.isMandatory && changes.isMandatory === false) {
    // Otherwise a proposal could drop the flag and then the stop.
    throw new OpError(
      `${quoted(activity.title)} is marked as a must-do, and a suggestion cannot change that.`,
    );
  }

  // how sure a place is comes with the place, never on its own
  const { selectedTransportOptionId, time, actualCost, verification, ...fields } = changes;
  const updated: Activity = { ...activity, ...fields };
  if (changes.estimatedCost !== undefined && changes.priceDetail === undefined && updated.priceDetail) {
    // "Free" or "12 each" was said about the old price.
    const { bookingLink } = updated.priceDetail;
    if (bookingLink) updated.priceDetail = { category: 'paid', bookingLink };
    else delete updated.priceDetail;
  }
  if (actualCost === null) delete updated.actualCost;
  else if (actualCost !== undefined) updated.actualCost = actualCost;
  if (selectedTransportOptionId !== undefined) {
    if (!activity.leg?.options.some((o) => o.id === selectedTransportOptionId)) {
      throw new OpError(`${quoted(activity.title)} has no "${selectedTransportOptionId}" travel option.`);
    }
    const chosen = activity.leg.options.find((o) => o.id === selectedTransportOptionId);
    // The mode is recorded as well: it outlives options that may not be stored (see `storage.ts`).
    updated.leg = {
      ...activity.leg,
      selectedOptionId: selectedTransportOptionId,
      ...(chosen ? { preferredMode: chosen.mode } : {}),
    };
    // The v1 string would otherwise contradict the new choice.
    delete updated.selectedTransport;
  }

  const newPlace = changes.place !== undefined && changes.place.id !== activity.place?.id;
  // The place that was only guessed, picked for sure.
  if (op.patch.place && !newPlace && verification === 'verified') updated.verification = 'verified';
  // Filling in the missing coordinates of a known place is not a move.
  const newPosition =
    changes.coordinates !== undefined &&
    (activity.coordinates
      ? haversineMeters(activity.coordinates, changes.coordinates) > SAME_PLACE_METERS
      : !activity.place);
  if (newPlace || (newPosition && op.patch.place === undefined)) {
    // Everything derived from the old place is now wrong.
    if (newPlace && changes.coordinates === undefined) delete updated.coordinates;
    if (changes.googleMapsUrl === undefined) delete updated.googleMapsUrl;
    if (changes.imageUrl === undefined) delete updated.imageUrl;
    delete updated.warnings;
    if (newPlace) updated.verification = verification ?? 'verified';
    else {
      delete updated.place;
      updated.verification = 'unverified';
    }
  }

  day.activities = day.activities.map((a) => (a === activity ? updated : a));
  holdRestatedTime();

  let reschedule = false;
  if (newPlace || newPosition) {
    state.relocated.add(activity.id);
    day.altered.add(activity.id);
    reschedule = true;
  }
  if (changes.durationMinutes !== undefined || selectedTransportOptionId !== undefined) {
    day.altered.add(activity.id);
    reschedule = true;
  }
  if (time !== undefined) {
    day.activities = day.activities.map((a) => (a === updated ? { ...a, time } : a));
    retimeRequest(day, activity.id, time);
    reschedule = true;
  }
  touch(day, reschedule);
}

function replaceActivity(state: State, op: Extract<ItineraryOp, { op: 'replace_activity' }>): void {
  const { day, activity } = findActivity(state, op.activityId);
  requireUnlocked(state, activity, 'replaced');
  requireOptional(state, activity, 'replaced');
  const replacement = buildActivity(op.activity, activity.id, op.activity.time ?? activity.time);
  replacement.isLocked = op.activity.isLocked ?? activity.isLocked;
  if (activity.timeChosen && replacement.time === activity.time) replacement.timeChosen = true;
  day.activities = day.activities.map((a) => (a === activity ? replacement : a));
  state.relocated.add(activity.id);
  day.altered.add(activity.id);
  if (op.activity.time !== undefined) {
    if (op.activity.time !== activity.time) retimeRequest(day, activity.id, op.activity.time);
    else day.requested.set(activity.id, op.activity.time);
  }
  touch(day);
}

function moveActivity(state: State, op: Extract<ItineraryOp, { op: 'move_activity' }>): void {
  const { day: source, index: from, activity } = findActivity(state, op.activityId);
  const target = findDay(state, op.toDayNumber);
  requireUnlocked(state, activity, 'moved');
  const remaining = source.activities.filter((a) => a !== activity);
  const list = source === target ? remaining : target.activities;
  const requested = source.requested.get(activity.id);
  // An hour this change asked for counts like one that belongs to the stop.
  const known = requested === undefined ? activity : { ...activity, timeChosen: true };
  const fallback = () =>
    source === target
      ? list.length
      : slotOnDay({ ...target.plan, activities: list }, known, state.options.preferences?.dayEnd);
  const index = Math.min(op.toIndex ?? fallback(), list.length);
  if (source === target && index === from) return;

  if (source !== target && requested !== undefined) {
    source.requested.delete(activity.id);
    target.requested.set(activity.id, requested);
  }

  source.activities = remaining;
  target.activities = [...list.slice(0, index), activity, ...list.slice(index)];
  target.displaced.add(activity.id);
  touch(source);
  touch(target);
}

/**
 * The ids that can be considered to have stayed put: a heaviest common subsequence of the old and
 * new order, preferring on ties to keep time-bound activities.
 */
function unmovedIds(before: Activity[], after: string[]): Set<string> {
  const weight = new Map(before.map((a) => [a.id, isTimeBound(a) ? 1.001 : 1]));
  const position = new Map(before.map((a, i) => [a.id, i]));
  const best = after.map((id) => ({ total: weight.get(id) ?? 1, from: -1 }));
  let end = -1;
  after.forEach((id, i) => {
    for (let j = 0; j < i; j++) {
      if ((position.get(after[j]!) ?? 0) >= (position.get(id) ?? 0)) continue;
      const total = best[j]!.total + (weight.get(id) ?? 1);
      if (total > best[i]!.total) best[i] = { total, from: j };
    }
    if (end === -1 || best[i]!.total > best[end]!.total) end = i;
  });
  const kept = new Set<string>();
  for (let i = end; i !== -1; i = best[i]!.from) kept.add(after[i]!);
  return kept;
}

function reorderDay(state: State, op: Extract<ItineraryOp, { op: 'reorder_day' }>): void {
  const day = findDay(state, op.dayNumber);
  const byId = new Map(day.activities.map((a) => [a.id, a]));
  const ordered = [...new Set(op.activityIds)]
    .map((id) => byId.get(id))
    .filter((a): a is Activity => a !== undefined);
  if (ordered.length !== day.activities.length || op.activityIds.length !== day.activities.length) {
    throw new OpError(`The new order must list each activity of day ${op.dayNumber} exactly once.`);
  }
  if (ordered.every((a, i) => a === day.activities[i])) return;
  if (state.options.respectLocks) {
    const locked = (list: Activity[]) =>
      list
        .filter(isProtected)
        .map((a) => a.id)
        .join('|');
    if (locked(ordered) !== locked(day.activities))
      throw new OpError('This order would move locked activities.');
  }
  const kept = unmovedIds(day.activities, op.activityIds);
  for (const id of op.activityIds) if (!kept.has(id)) day.displaced.add(id);
  day.activities = ordered;
  touch(day);
}

/** Cuts days off the end of the trip, or adds empty ones there. */
function setLength(state: State, length: number): void {
  if (length === state.days.length) return;
  state.days = state.days.slice(0, length);
  while (state.days.length < length) {
    const { date, dayNumber } = state.days.at(-1)!.plan;
    const day = dayState({ date: addDays(date, 1), dayNumber: dayNumber + 1, activities: [] });
    touch(day, false);
    state.days.push(day);
  }
  state.tripChanged = true;
}

function updateTrip(state: State, op: Extract<ItineraryOp, { op: 'update_trip' }>): void {
  const { startDate, durationDays, preferences, ...fields } = op.patch;
  const wanted: Partial<Itinerary> = { ...fields };
  const refused = (days: DayState[], keep: (activity: Activity) => boolean) =>
    state.options.respectLocks === true && days.some((d) => d.activities.some(keep));
  const length = durationDays ?? state.days.length;
  const isShifted = ({ plan }: DayState) =>
    startDate !== undefined && plan.date !== addDays(startDate, plan.dayNumber - 1);

  // Everything that can be refused comes first: an operation applies as a whole or not at all.
  if (startDate !== undefined && !isValidDate(startDate)) {
    throw new OpError(`"${startDate}" is not a valid start date.`);
  }
  if (state.days.length === 0 && length > 0) throw new OpError('This trip has no days yet.');
  if (refused(state.days.slice(length), (a) => isProtected(a) || a.isMandatory === true)) {
    throw new OpError('A shorter trip would lose locked or must-do activities on its last days.');
  }
  if (refused(state.days.slice(0, length).filter(isShifted), isProtected)) {
    throw new OpError('Changing the start date would move locked activities to other dates.');
  }

  if (durationDays !== undefined) {
    setLength(state, durationDays);
    wanted.durationDays = durationDays;
  }
  if (startDate !== undefined) {
    for (const day of state.days.filter(isShifted)) {
      day.plan = { ...day.plan, date: addDays(startDate, day.plan.dayNumber - 1) };
      touch(day, false);
    }
    wanted.startDate = startDate;
  }
  const current = state.trip.preferences;
  if (preferences !== undefined) wanted.preferences = mergePreferences(current, preferences);

  const before = { ...state.trip, preferences: current ?? {} };
  const patch = Object.fromEntries(
    Object.entries(wanted).filter(
      ([key, v]) => v !== undefined && !sameValue(v, before[key as keyof Itinerary]),
    ),
  );
  if (Object.keys(patch).length === 0) return;
  state.trip = { ...state.trip, ...patch };
  state.tripChanged = true;
}

/** An emptied title is no title. */
function updateDay(state: State, op: Extract<ItineraryOp, { op: 'update_day' }>): void {
  const day = findDay(state, op.dayNumber);
  const plan = { ...day.plan };
  const changed = (['title', 'summary'] as const).filter(
    (key) => op.patch[key] !== undefined && op.patch[key] !== (plan[key] ?? ''),
  );
  if (changed.length === 0) return;
  for (const key of changed) {
    if (op.patch[key]) plan[key] = op.patch[key];
    else delete plan[key];
  }
  day.plan = plan;
  touch(day, false);
}

function applyOne(state: State, op: ItineraryOp): void {
  switch (op.op) {
    case 'add_activity':
      return addActivity(state, op);
    case 'remove_activity':
      return removeActivity(state, op);
    case 'update_activity':
      return updateActivity(state, op);
    case 'replace_activity':
      return replaceActivity(state, op);
    case 'move_activity':
      return moveActivity(state, op);
    case 'reorder_day':
      return reorderDay(state, op);
    case 'update_trip':
      return updateTrip(state, op);
    case 'update_day':
      return updateDay(state, op);
  }
}

/** Reschedules one edited day following the rules described at the top of this file. */
function reschedule(state: State, day: DayState, originals: Map<string, Original>): DayPlan {
  const list = day.activities;
  const plan: DayPlan = { ...day.plan, activities: list };
  const wasHere = new Set(day.source.activities.map((a) => a.id));
  const timeline = timelineStarts(list);

  const firstMoved = list.findIndex((a, i) => day.source.activities[i]?.id !== a.id || state.added.has(a.id));
  const firstAltered = list.findIndex((a) => day.altered.has(a.id));
  const movedAt = firstMoved === -1 ? list.length : firstMoved;
  const untouched = firstAltered !== -1 && firstAltered < movedAt ? firstAltered + 1 : movedAt;

  const notBefore: Record<string, string> = {};
  const fixedIds: string[] = [];
  /** Stops whose own hour gave way to a new order. */
  const givenUp = new Set<string>();
  /** Timeline positions from which the day's start is taken. */
  const starts: number[] = [];
  const originalOf = (id: string) => (state.added.has(id) ? undefined : originals.get(id));

  list.forEach((activity, i) => {
    const original = originalOf(activity.id);
    const requested = day.requested.get(activity.id);
    if (requested !== undefined) {
      notBefore[activity.id] = requested;
      starts.push(timeline[i] ?? 0);
    }
    if (!original) return;
    const stayed = wasHere.has(activity.id) && !day.displaced.has(activity.id);
    if (requested === undefined) {
      if (wasHere.has(activity.id)) starts.push(original.start);
      if (i < untouched) notBefore[activity.id] = original.activity.time;
      else if (isTimeBound(activity)) {
        // A stop placed ahead of something that used to be earlier is meant to happen earlier too.
        const next = timeline[i + 1];
        if (stayed || next === undefined || (next ?? 0) >= original.start) {
          notBefore[activity.id] = original.activity.time;
          // a day begins with what is put at its top
          if (i === 0) starts.push(original.start);
        } else if (activity.timeChosen) givenUp.add(activity.id);
      }
    } else if (requested !== original.activity.time) return;
    // What comes before the edit stays exactly where it was, tight connections and all.
    if (i < untouched && !state.relocated.has(activity.id)) fixedIds.push(activity.id);
    // Arrivals, departures and check-ins do not move unless the edit moved them.
    if (stayed && activity.type === 'logistics') fixedIds.push(activity.id);
  });

  // Late-night stops say when the evening ends, not when the day begins.
  const sameDay = starts.filter((start) => start < MINUTES_PER_DAY);
  const earliest = sameDay.length > 0 ? Math.min(...sameDay) : Math.min(...starts) - MINUTES_PER_DAY;
  // Something new ahead of an evening out has the free day to itself.
  const [first] = list;
  const residents = list.filter((a) => wasHere.has(a.id));
  const free = first && first !== residents[0] && first.type !== 'nightlife' && isFreeByDay(residents);
  let dayStart: string;
  if (free) dayStart = notBefore[first.id] ?? emptyDayStart(state, day) ?? '09:00';
  else if (Number.isFinite(earliest)) dayStart = formatTime(earliest);
  else dayStart = emptyDayStart(state, day) ?? list.find((a) => originals.has(a.id))?.time ?? '09:00';

  // Closing gaps would pull the daytime into the night on a day that begins in the small hours, and the
  // evening into the day that was free.
  if (free || (tryParseTime(dayStart) ?? 0) < SMALL_HOURS_END) {
    for (const activity of free ? residents : list) {
      const original = originalOf(activity.id);
      if (original) notBefore[activity.id] ??= original.activity.time;
    }
  }
  const next = retimeDay(plan, { dayStart, notBefore, fixedIds }).day;
  if (givenUp.size === 0) return next;
  return { ...next, activities: next.activities.map((a) => (givenUp.has(a.id) ? withoutChosenTime(a) : a)) };
}

function withoutChosenTime(activity: Activity): Activity {
  const next = { ...activity };
  delete next.timeChosen;
  return next;
}

export function applyOps(
  itinerary: Itinerary,
  ops: ItineraryOp[],
  opts: ApplyOpsOptions = {},
): ApplyOpsResult {
  const state: State = {
    trip: itinerary,
    days: itinerary.days.map(dayState),
    relocated: new Set(),
    added: new Set(),
    tripChanged: false,
    options: opts,
  };

  const errors: ApplyOpsResult['errors'] = [];
  let applied = 0;
  ops.forEach((raw, index) => {
    // Operations may come straight from a model, so their shape is checked here too.
    const parsed = ItineraryOpSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      errors.push({
        index,
        message: `Invalid operation: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim(),
      });
      return;
    }
    try {
      applyOne(state, parsed.data);
      applied++;
    } catch (error) {
      if (!(error instanceof OpError)) throw error;
      errors.push({ index, message: error.message });
    }
  });

  const changedDays = state.days.filter((d) => d.touched);
  if (changedDays.length === 0 && !state.tripChanged)
    return { itinerary, changedDayNumbers: [], applied, errors };

  const originalDays = itinerary.days.map((d) => d.activities);
  const originals = new Map<string, Original>(
    originalDays.flatMap((activities) => {
      const starts = timelineStarts(activities);
      return activities.map((activity, i) => [activity.id, { activity, start: starts[i] ?? 0 }]);
    }),
  );
  const previousNext = nextActivityIds(originalDays);

  const slots = new Map(
    itinerary.days.flatMap((d) => d.activities.map((activity) => [activity.id, { activity, date: d.date }])),
  );

  const days = state.days.map((day) => {
    if (!day.touched) return day.source;
    let plan: DayPlan = { ...day.plan, activities: day.activities };
    if (day.reschedule) {
      day.activities = clearStaleLegs(previousNext, day.activities, state.relocated);
      plan =
        opts.retime === false
          ? { ...day.plan, activities: day.activities }
          : reschedule(state, day, originals);
    }
    return {
      ...plan,
      activities: plan.activities.map((a) => dropStaleWarnings(a, plan.date, slots.get(a.id))),
    };
  });

  const next: Itinerary = { ...state.trip, days };
  if (opts.now !== undefined) next.updatedAt = opts.now;
  return {
    itinerary: next,
    changedDayNumbers: changedDays.map((d) => d.plan.dayNumber).sort((a, b) => a - b),
    applied,
    errors,
  };
}

/* ------------------------------------------------------------------ */
/* Previews                                                            */
/* ------------------------------------------------------------------ */

function locate(
  itinerary: Itinerary,
  id: string,
): { day: DayPlan; index: number; activity: Activity } | null {
  for (const day of itinerary.days) {
    const index = day.activities.findIndex((a) => a.id === id);
    const activity = day.activities[index];
    if (activity) return { day, index, activity };
  }
  return null;
}

/** Previews are English sentences and must read the same on the server and in the browser. */
const PREVIEW_LOCALE = 'en-US';

function describeUpdate(patch: ActivityPatch, name: string, day: number, currency: string): string {
  const changes: string[] = [];
  if (patch.title !== undefined) changes.push(`rename to ${quoted(patch.title)}`);
  if (patch.time !== undefined) changes.push(`start at ${patch.time}`);
  if (patch.durationMinutes !== undefined) changes.push(`last ${formatDuration(patch.durationMinutes)}`);
  if (patch.location !== undefined || patch.place !== undefined || patch.coordinates !== undefined) {
    changes.push('change the location');
  }
  if (patch.estimatedCost !== undefined)
    changes.push(`estimated cost ${formatMoney(patch.estimatedCost, currency, PREVIEW_LOCALE)}`);
  if (patch.actualCost === null) changes.push('remove what was paid');
  else if (patch.actualCost !== undefined)
    changes.push(`actual cost ${formatMoney(patch.actualCost, currency, PREVIEW_LOCALE)}`);
  if (patch.userNotes !== undefined) changes.push('update the note');
  if (patch.feedback !== undefined)
    changes.push(patch.feedback === 'neutral' ? 'clear feedback' : `mark as ${patch.feedback}d`);
  if (patch.isLocked !== undefined) changes.push(patch.isLocked ? 'lock' : 'unlock');
  if (patch.selectedTransportOptionId !== undefined)
    changes.push(`travel on by ${patch.selectedTransportOptionId}`);
  if (patch.description !== undefined) changes.push('update the description');
  return `Change ${name} on Day ${day}${changes.length > 0 ? `: ${changes.join(', ')}` : ''}`;
}

function describeTrip(patch: Extract<ItineraryOp, { op: 'update_trip' }>['patch'], currency: string): string {
  const changes: string[] = [];
  if (patch.title !== undefined) changes.push(`title ${quoted(patch.title)}`);
  if (patch.summary !== undefined) changes.push('summary');
  if (patch.startDate !== undefined)
    changes.push(`start date ${formatDate(patch.startDate, PREVIEW_LOCALE)}`);
  if (patch.durationDays !== undefined) changes.push(`length ${countLabel(patch.durationDays, 'day')}`);
  if (patch.totalBudget !== undefined)
    changes.push(`budget ${formatMoney(patch.totalBudget, patch.currency ?? currency, PREVIEW_LOCALE)}`);
  if (patch.currency !== undefined) changes.push(`currency ${patch.currency}`);
  if (patch.travelers !== undefined) changes.push(countLabel(patch.travelers, 'traveler'));
  if (patch.interests !== undefined) changes.push('interests');
  if (patch.preferences !== undefined) changes.push('preferences');
  if (patch.logistics !== undefined) changes.push('arrival, departure or stay');
  if (patch.notes !== undefined) changes.push('notes');
  return `Update the trip${changes.length > 0 ? `: ${changes.join(', ')}` : ''}`;
}

/** `before` is the trip as it stands when the operation runs, `after` once it has been applied. */
function describeOp(before: Itinerary, after: Itinerary, op: ItineraryOp): string {
  const name = (id: string) => quoted(locate(before, id)?.activity.title ?? '');
  const dayOf = (id: string) => locate(before, id)?.day.dayNumber ?? 0;
  switch (op.op) {
    case 'add_activity': {
      const where = op.afterActivityId !== undefined ? ` after ${name(op.afterActivityId)}` : '';
      const when = op.activity.time !== undefined ? ` at ${op.activity.time}` : '';
      return `Add ${quoted(op.activity.title)} to Day ${op.dayNumber}${where}${when}`;
    }
    case 'remove_activity':
      return `Remove ${name(op.activityId)} from Day ${dayOf(op.activityId)}`;
    case 'update_activity':
      return describeUpdate(op.patch, name(op.activityId), dayOf(op.activityId), before.currency);
    case 'replace_activity':
      return `Replace ${name(op.activityId)} with ${quoted(op.activity.title)} on Day ${dayOf(op.activityId)}`;
    case 'move_activity': {
      const moved = locate(after, op.activityId);
      const previous = moved?.day.activities[moved.index - 1];
      const spot = previous ? `after ${quoted(previous.title)}` : 'at the start';
      return `Move ${name(op.activityId)} to Day ${op.toDayNumber} ${spot}`;
    }
    case 'reorder_day': {
      const titles = op.activityIds.slice(0, 6).map(name).join(', ');
      return `Reorder Day ${op.dayNumber}: ${titles}${op.activityIds.length > 6 ? ', …' : ''}`;
    }
    case 'update_trip':
      return describeTrip(op.patch, before.currency);
    case 'update_day':
      return op.patch.title !== undefined
        ? `Rename Day ${op.dayNumber} to ${quoted(op.patch.title)}`
        : `Update the summary of Day ${op.dayNumber}`;
  }
}

/** One readable line per operation, for the "Cicerone wants to make N changes" preview. */
export function describeOps(itinerary: Itinerary, ops: ItineraryOp[]): string[] {
  let counter = 0;
  let current = itinerary;
  return ops.map((op) => {
    const result = applyOps(current, [op], { retime: false, newId: () => `preview-${++counter}` });
    const [error] = result.errors;
    const line = error ? `Cannot apply: ${error.message}` : describeOp(current, result.itinerary, op);
    current = result.itinerary;
    return line;
  });
}

/* ------------------------------------------------------------------ */
/* Diff                                                                */
/* ------------------------------------------------------------------ */

export interface ItineraryDiff {
  /** Ids (in `after`) of activities that are new. */
  added: string[];
  /** Ids (in `before`) of activities that are gone. */
  removed: string[];
  /** Ids (in `after`) that changed day or order. */
  moved: string[];
  /** Ids (in `after`) whose start or duration changed. */
  retimed: string[];
  /** Ids (in `after`) that kept their id but now describe something else. */
  replaced: string[];
  /** Title by activity id, covering every id listed above. */
  titles: Record<string, string>;
  summary: string;
}

interface Placed {
  activity: Activity;
  dayNumber: number;
}

const placed = (itinerary: Itinerary): Placed[] =>
  itinerary.days.flatMap((day) => day.activities.map((activity) => ({ activity, dayNumber: day.dayNumber })));

const titleKey = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * What changed between two versions of a trip. Activities are matched by id, then by title, since a
 * regenerated plan may carry new ids.
 */
export function diffItineraries(before: Itinerary, after: Itinerary): ItineraryDiff {
  const unmatched = new Map(placed(before).map((p) => [p.activity.id, p]));
  const current = placed(after);
  const pairs = new Map<string, Placed>();
  for (const item of current) {
    const match = unmatched.get(item.activity.id);
    if (!match) continue;
    pairs.set(item.activity.id, match);
    unmatched.delete(item.activity.id);
  }
  for (const item of current) {
    if (pairs.has(item.activity.id)) continue;
    const key = titleKey(item.activity.title);
    const match = [...unmatched.values()].find((p) => titleKey(p.activity.title) === key);
    if (!match) continue;
    pairs.set(item.activity.id, match);
    unmatched.delete(match.activity.id);
  }

  const diff: ItineraryDiff = {
    added: [],
    removed: [],
    moved: [],
    retimed: [],
    replaced: [],
    titles: {},
    summary: '',
  };
  const note = (list: string[], activity: Activity) => {
    list.push(activity.id);
    diff.titles[activity.id] = activity.title;
  };

  for (const day of after.days) {
    // Order is compared only among activities that were already on this day.
    const stayed = day.activities.filter((a) => pairs.get(a.id)?.dayNumber === day.dayNumber);
    const previousOrder = before.days.find((d) => d.dayNumber === day.dayNumber)?.activities ?? [];
    const newIdByOld = new Map(stayed.map((a) => [pairs.get(a.id)!.activity.id, a.id]));
    const oldOrder = previousOrder
      .filter((a) => newIdByOld.has(a.id))
      .map((a) => ({ ...a, id: newIdByOld.get(a.id)! }));
    const kept = unmovedIds(
      oldOrder,
      stayed.map((a) => a.id),
    );

    for (const activity of day.activities) {
      const match = pairs.get(activity.id);
      if (!match) {
        note(diff.added, activity);
        continue;
      }
      if (match.dayNumber !== day.dayNumber || !kept.has(activity.id)) note(diff.moved, activity);
      const old = match.activity;
      if (old.time !== activity.time || old.durationMinutes !== activity.durationMinutes)
        note(diff.retimed, activity);
      const samePlace = old.place !== undefined && old.place.id === activity.place?.id;
      // Another id from the same provider is another venue, whatever it is called.
      const newVenue =
        old.place !== undefined && old.place.provider === activity.place?.provider && !samePlace;
      if (newVenue || (titleKey(old.title) !== titleKey(activity.title) && !samePlace))
        note(diff.replaced, activity);
    }
  }
  for (const { activity } of unmatched.values()) note(diff.removed, activity);

  const newDates = after.days.some((day) =>
    before.days.some((old) => old.dayNumber === day.dayNumber && old.date !== day.date),
  );
  const parts: string[] = [];
  if (after.days.length !== before.days.length) parts.push(`now ${countLabel(after.days.length, 'day')}`);
  if (newDates) parts.push('new dates');
  diff.summary = summarize(diff, current, parts);
  return diff;
}

function summarize(diff: ItineraryDiff, after: Placed[], parts: string[]): string {
  const names = (ids: string[]) =>
    ids.length <= 3 ? ids.map((id) => quoted(diff.titles[id] ?? '')).join(', ') : `${ids.length} stops`;
  if (diff.added.length > 0) parts.push(`added ${names(diff.added)}`);
  if (diff.removed.length > 0) parts.push(`removed ${names(diff.removed)}`);
  if (diff.replaced.length > 0) parts.push(`changed ${names(diff.replaced)}`);
  if (diff.moved.length > 0) {
    const days = new Set(after.filter((p) => diff.moved.includes(p.activity.id)).map((p) => p.dayNumber));
    parts.push(`moved ${names(diff.moved)}${days.size === 1 ? ` on Day ${[...days][0]}` : ''}`);
  }
  if (diff.retimed.length > 0) parts.push(`new times for ${names(diff.retimed)}`);
  if (parts.length === 0) return 'No changes to the schedule.';
  const sentence = parts.join('; ');
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
}
