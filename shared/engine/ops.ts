/**
 * The reducer behind every edit: manual changes, undo/redo and the agent's proposals.
 *
 * How edited days are rescheduled (when `retime` is on): an edit never moves anything that comes
 * before it; a time the operation asked for is honoured as the earliest start; meals, nights out,
 * transfers and logistics are never pulled earlier than they were; everything else after the edit
 * starts as early as `retimeDay` allows.
 */

import { ItineraryOpSchema } from '../ops.ts';
import type { ActivityPatch, ItineraryOp, NewActivity } from '../ops.ts';
import type { Activity, ActivityType, DayPlan, Itinerary, TravelPreferences } from '../schemas.ts';
import { formatDuration, formatMoney } from '../format.ts';
import { newId } from '../id.ts';
import { mergePreferences } from '../personalization.ts';
import { haversineMeters } from './geo.ts';
import { clearStaleLegs, nextActivityIds, quoted } from './internal.ts';
import { retimeDay } from './schedule.ts';
import { addDays, formatDate, formatTime, isValidDate, roundUpMinutes, tryParseTime } from './time.ts';
import { legMinutes } from './transport.ts';
import { ENGINE_WARNING_CODES } from './validate.ts';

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

/** Types whose time of day is part of what they are. */
const TIME_BOUND: ReadonlySet<ActivityType> = new Set<ActivityType>([
  'food',
  'nightlife',
  'transport',
  'logistics',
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

interface State {
  trip: Itinerary;
  days: DayState[];
  relocated: Set<string>;
  tripChanged: boolean;
  options: ApplyOpsOptions;
}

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

/** Feasibility warnings describe one slot at one place; once either changes they are stale. */
function dropStaleWarnings(
  activity: Activity,
  date: string,
  before: { activity: Activity; date: string } | undefined,
): Activity {
  if (!before || !activity.warnings) return activity;
  const old = before.activity;
  const same =
    date === before.date &&
    activity.time === old.time &&
    activity.durationMinutes === old.durationMinutes &&
    activity.place?.id === old.place?.id;
  if (same) return activity;
  const kept = activity.warnings.filter((w) => !ENGINE_WARNING_CODES.has(w.code));
  if (kept.length === activity.warnings.length) return activity;
  const next = { ...activity };
  if (kept.length > 0) next.warnings = kept;
  else delete next.warnings;
  return next;
}

/** Index at which an activity starting at `time` keeps the list in time order. */
function indexByTime(activities: Activity[], time: string): number {
  const minutes = tryParseTime(time) ?? 0;
  const later = activities.findIndex((a) => timeOf(a) > minutes);
  return later === -1 ? activities.length : later;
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
    verification: data.place ? 'verified' : 'unverified',
  };
}

/** A plausible provisional time for an activity the scheduler has yet to place. */
function provisionalTime(state: State, activities: Activity[], index: number): string {
  const previous = activities[index - 1];
  if (previous)
    return formatTime(roundUpMinutes(timeOf(previous) + previous.durationMinutes + legMinutes(previous), 5));
  return activities[0]?.time ?? preferredDayStart(state) ?? '09:00';
}

function addActivity(state: State, op: Extract<ItineraryOp, { op: 'add_activity' }>): void {
  const day = findDay(state, op.dayNumber);
  if (op.activityId !== undefined && idExists(state, op.activityId)) {
    throw new OpError(`An activity with id ${op.activityId} already exists.`);
  }
  const list = day.activities;
  let index = list.length;
  if (op.afterActivityId !== undefined) {
    const after = list.findIndex((a) => a.id === op.afterActivityId);
    if (after === -1) throw new OpError(`The activity to insert after is not on day ${op.dayNumber}.`);
    index = after + 1;
  } else if (op.index !== undefined) {
    index = Math.min(op.index, list.length);
  } else if (op.activity.time !== undefined) {
    index = indexByTime(list, op.activity.time);
  }

  const generate = state.options.newId ?? (() => newId('act'));
  let id = op.activityId ?? generate();
  for (let attempt = 0; op.activityId === undefined && idExists(state, id) && attempt < 5; attempt++)
    id = generate();
  if (idExists(state, id)) throw new OpError('Could not create a unique id for the new activity.');

  const activity = buildActivity(op.activity, id, op.activity.time ?? provisionalTime(state, list, index));
  day.activities = [...list.slice(0, index), activity, ...list.slice(index)];
  day.displaced.add(id);
  if (op.activity.time !== undefined) day.requested.set(id, op.activity.time);
  touch(day);
}

function removeActivity(state: State, op: Extract<ItineraryOp, { op: 'remove_activity' }>): void {
  const { day, activity } = findActivity(state, op.activityId);
  requireUnlocked(state, activity, 'removed');
  day.activities = day.activities.filter((a) => a !== activity);
  touch(day);
}

const sameValue = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Changes the requested start time, moving the activity if its position no longer fits. */
function retimeRequest(day: DayState, id: string, time: string): void {
  const index = day.activities.findIndex((a) => a.id === id);
  const activity = day.activities[index];
  if (!activity) return;
  const minutes = tryParseTime(time) ?? 0;
  const previous = day.activities[index - 1];
  const next = day.activities[index + 1];
  if ((previous && timeOf(previous) > minutes) || (next && timeOf(next) < minutes)) {
    const others = day.activities.filter((a) => a.id !== id);
    others.splice(indexByTime(others, time), 0, activity);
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
      if (key === 'selectedTransportOptionId') return value !== activity.leg?.selectedOptionId;
      return !sameValue(value, current[key as keyof ActivityPatch]);
    }),
  ) as ActivityPatch;
  const keys = Object.keys(changes);
  if (keys.length === 0) return;

  if (state.options.respectLocks && isProtected(activity)) {
    const forbidden = keys.filter((key) => !HARMLESS_ON_LOCKED.has(key));
    if (forbidden.length > 0) {
      throw new OpError(
        `${quoted(activity.title)} is locked; only notes and feedback can change (not ${forbidden.join(', ')}).`,
      );
    }
  }

  const { selectedTransportOptionId, time, ...fields } = changes;
  const updated: Activity = { ...activity, ...fields };
  if (selectedTransportOptionId !== undefined) {
    if (!activity.leg?.options.some((o) => o.id === selectedTransportOptionId)) {
      throw new OpError(`${quoted(activity.title)} has no "${selectedTransportOptionId}" travel option.`);
    }
    updated.leg = { ...activity.leg, selectedOptionId: selectedTransportOptionId };
    // The v1 string would otherwise contradict the new choice.
    delete updated.selectedTransport;
  }

  const newPlace = changes.place !== undefined && changes.place.id !== activity.place?.id;
  const newPosition =
    changes.coordinates !== undefined &&
    (!activity.coordinates || haversineMeters(activity.coordinates, changes.coordinates) > SAME_PLACE_METERS);
  if (newPlace || (newPosition && changes.place === undefined)) {
    // Everything derived from the old place is now wrong.
    if (newPlace && changes.coordinates === undefined) delete updated.coordinates;
    if (changes.googleMapsUrl === undefined) delete updated.googleMapsUrl;
    if (changes.imageUrl === undefined) delete updated.imageUrl;
    delete updated.warnings;
    if (newPlace) updated.verification = 'verified';
    else {
      delete updated.place;
      updated.verification = 'unverified';
    }
  }

  day.activities = day.activities.map((a) => (a === activity ? updated : a));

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
  const replacement = buildActivity(op.activity, activity.id, op.activity.time ?? activity.time);
  replacement.isLocked = op.activity.isLocked ?? activity.isLocked;
  day.activities = day.activities.map((a) => (a === activity ? replacement : a));
  state.relocated.add(activity.id);
  day.altered.add(activity.id);
  if (op.activity.time !== undefined && op.activity.time !== activity.time) {
    retimeRequest(day, activity.id, op.activity.time);
  }
  touch(day);
}

function moveActivity(state: State, op: Extract<ItineraryOp, { op: 'move_activity' }>): void {
  const { day: source, index: from, activity } = findActivity(state, op.activityId);
  const target = findDay(state, op.toDayNumber);
  requireUnlocked(state, activity, 'moved');
  const remaining = source.activities.filter((a) => a !== activity);
  const list = source === target ? remaining : target.activities;
  const index = Math.min(op.toIndex ?? list.length, list.length);
  if (source === target && index === from) return;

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
  const weight = new Map(before.map((a) => [a.id, TIME_BOUND.has(a.type) ? 1.001 : 1]));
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

function updateTrip(state: State, op: Extract<ItineraryOp, { op: 'update_trip' }>): void {
  const { startDate, preferences, ...fields } = op.patch;
  const patch: Partial<Itinerary> = Object.fromEntries(
    Object.entries(fields).filter(([, v]) => v !== undefined),
  );

  if (startDate !== undefined) {
    if (!isValidDate(startDate)) throw new OpError(`"${startDate}" is not a valid start date.`);
    const shifted = state.days.filter((d) => d.plan.date !== addDays(startDate, d.plan.dayNumber - 1));
    const locked = shifted.some((d) => d.activities.some(isProtected));
    if (state.options.respectLocks && locked) {
      throw new OpError('Changing the start date would move locked activities to other dates.');
    }
    for (const day of shifted) {
      day.plan = { ...day.plan, date: addDays(startDate, day.plan.dayNumber - 1) };
      touch(day, false);
    }
    patch.startDate = startDate;
  }
  if (preferences !== undefined) patch.preferences = mergePreferences(state.trip.preferences, preferences);

  state.trip = { ...state.trip, ...patch };
  state.tripChanged = true;
}

function updateDay(state: State, op: Extract<ItineraryOp, { op: 'update_day' }>): void {
  const day = findDay(state, op.dayNumber);
  const patch = Object.fromEntries(
    Object.entries(op.patch).filter(
      ([key, v]) => v !== undefined && v !== day.plan[key as 'title' | 'summary'],
    ),
  );
  if (Object.keys(patch).length === 0) return;
  day.plan = { ...day.plan, ...patch };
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
function reschedule(state: State, day: DayState, originals: Map<string, Activity>): DayPlan {
  const list = day.activities;
  const plan: DayPlan = { ...day.plan, activities: list };
  const wasHere = new Set(day.source.activities.map((a) => a.id));

  const firstMoved = list.findIndex((a, i) => day.source.activities[i]?.id !== a.id);
  const firstAltered = list.findIndex((a) => day.altered.has(a.id));
  const movedAt = firstMoved === -1 ? list.length : firstMoved;
  const untouched = firstAltered !== -1 && firstAltered < movedAt ? firstAltered + 1 : movedAt;

  const notBefore: Record<string, string> = {};
  const fixedIds: string[] = [];
  const starts: string[] = [...day.requested.values()];

  list.forEach((activity, i) => {
    const original = originals.get(activity.id);
    const requested = day.requested.get(activity.id);
    if (requested !== undefined) {
      notBefore[activity.id] = requested;
      return;
    }
    if (!original) return;
    const stayed = wasHere.has(activity.id) && !day.displaced.has(activity.id);
    if (wasHere.has(activity.id)) starts.push(original.time);
    if (i < untouched) notBefore[activity.id] = original.time;
    else if (TIME_BOUND.has(activity.type)) {
      // A stop placed ahead of something that used to be earlier is meant to happen earlier too.
      const next = list[i + 1];
      if (stayed || !next || timeOf(next) >= timeOf(original)) notBefore[activity.id] = original.time;
    }
    // Arrivals, departures and check-ins do not move unless the edit moved them.
    if (stayed && activity.type === 'logistics') fixedIds.push(activity.id);
  });

  const dayStart =
    starts.sort()[0] ?? preferredDayStart(state) ?? list.find((a) => originals.has(a.id))?.time ?? '09:00';
  return retimeDay(plan, { dayStart, notBefore, fixedIds }).day;
}

export function applyOps(
  itinerary: Itinerary,
  ops: ItineraryOp[],
  opts: ApplyOpsOptions = {},
): ApplyOpsResult {
  const state: State = {
    trip: itinerary,
    days: itinerary.days.map((day) => ({
      source: day,
      plan: day,
      activities: day.activities,
      touched: false,
      reschedule: false,
      requested: new Map(),
      displaced: new Set(),
      altered: new Set(),
    })),
    relocated: new Set(),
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
  const originals = new Map(originalDays.flat().map((a) => [a.id, a]));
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

function describeUpdate(patch: ActivityPatch, name: string, day: number, currency: string): string {
  const changes: string[] = [];
  if (patch.title !== undefined) changes.push(`rename to ${quoted(patch.title)}`);
  if (patch.time !== undefined) changes.push(`start at ${patch.time}`);
  if (patch.durationMinutes !== undefined) changes.push(`last ${formatDuration(patch.durationMinutes)}`);
  if (patch.location !== undefined || patch.place !== undefined || patch.coordinates !== undefined) {
    changes.push('change the location');
  }
  if (patch.estimatedCost !== undefined)
    changes.push(`estimated cost ${formatMoney(patch.estimatedCost, currency)}`);
  if (patch.actualCost !== undefined) changes.push(`actual cost ${formatMoney(patch.actualCost, currency)}`);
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
  if (patch.startDate !== undefined) changes.push(`start date ${formatDate(patch.startDate)}`);
  if (patch.totalBudget !== undefined)
    changes.push(`budget ${formatMoney(patch.totalBudget, patch.currency ?? currency)}`);
  if (patch.currency !== undefined) changes.push(`currency ${patch.currency}`);
  if (patch.travelers !== undefined)
    changes.push(`${patch.travelers} traveler${patch.travelers === 1 ? '' : 's'}`);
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
      if (titleKey(old.title) !== titleKey(activity.title) && !samePlace) note(diff.replaced, activity);
    }
  }
  for (const { activity } of unmatched.values()) note(diff.removed, activity);

  diff.summary = summarize(diff, current);
  return diff;
}

function summarize(diff: ItineraryDiff, after: Placed[]): string {
  const names = (ids: string[]) =>
    ids.length <= 3 ? ids.map((id) => quoted(diff.titles[id] ?? '')).join(', ') : `${ids.length} stops`;
  const parts: string[] = [];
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
