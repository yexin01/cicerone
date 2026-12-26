/**
 * Re-timing the rest of a day without a model: running late, starting from now, or calling it a day.
 *
 * The result is a list of ordinary itinerary operations, and the preview is what the engine's own
 * reducer makes of them, so what is shown is what Apply does (and one Undo takes back). Locked,
 * booked, blocked and travel stops never move; nothing is dropped unless the traveler says so.
 */

import { checkOpen } from '../../../shared/engine/hours.ts';
import { applyOps } from '../../../shared/engine/ops.ts';
import {
  dayEndMinutes,
  DEFAULT_DAY_END,
  findFreeSlots,
  retimeDay,
  timelineStarts,
} from '../../../shared/engine/schedule.ts';
import { formatTime, MINUTES_PER_DAY, roundUpMinutes } from '../../../shared/engine/time.ts';
import { legMinutes } from '../../../shared/engine/transport.ts';
import type {
  Activity,
  ActivityType,
  DayPlan,
  Itinerary,
  OpeningHours,
  TravelPreferences,
} from '../../../shared/schemas.ts';
import type { ItineraryOp, NewActivity } from '../../../shared/ops.ts';
import { dayStops, fixedReason, followingDay, type DayStop, type FixedReason } from './dayModel.ts';

/** Stops whose time of day is part of what they are: starting from now does not pull them earlier. */
const TIME_BOUND: ReadonlySet<ActivityType> = new Set(['food', 'nightlife', 'transport', 'logistics']);
const SHORTEST_VISIT = 15;
const DEFAULT_TRAVEL = 15;
const ROUND = 5;
/** A meal pushed further than this is another meal: the traveler decides instead. */
const LATEST_MEAL_SHIFT = 180;

export type ReplanMode = { kind: 'late'; delayMinutes: number } | { kind: 'now' };

/**
 * What to do with a stop that no longer fits. `after`: after the booked stop it runs into.
 * `keep`: leave it as the new times have it.
 */
export type Choice = 'keep' | 'after' | 'tomorrow' | 'skip' | 'shorten';

export interface ReplanRequest {
  itinerary: Itinerary;
  dayNumber: number;
  /** Now on the day's timeline (past 1440 in the small hours). */
  nowMin: number;
  mode: ReplanMode;
  /** The first stop to re-time. */
  startId: string;
  doneIds: ReadonlySet<string>;
  bookedIds: ReadonlySet<string>;
  choices?: Readonly<Record<string, Choice>>;
  /** Opening hours by activity id, where they are known. */
  hours?: Readonly<Record<string, OpeningHours>>;
  /** Minutes from where the traveler is to the first stop. Default: the leg from the stop before. */
  travelToStart?: number;
  preferences?: TravelPreferences;
}

export interface ReplanRow {
  activityId: string;
  title: string;
  before: string;
  /** `null` when it leaves the plan. */
  after: string | null;
  minutes: number;
  shortened: boolean;
  /** `undecided`: it no longer fits and the traveler has not said what to do with it. */
  fate: 'moved' | 'same' | 'held' | 'tomorrow' | 'skipped' | 'undecided';
  held?: FixedReason;
}

export type IssueKind = 'collision' | 'closed' | 'closes-early' | 'day-end' | 'past-midnight';

export interface ReplanIssue {
  activityId: string;
  title: string;
  kind: IssueKind;
  message: string;
  options: Choice[];
  /** What happens to the stop as things stand; `null` until the traveler decides. */
  choice: Choice | null;
  /** The length it would be cut to by `shorten`. */
  shortenTo?: number;
}

/** A stop that would be given another time. */
export interface TimeChange {
  activityId: string;
  title: string;
  before: string;
  after: string;
}

export interface Replan {
  ops: ItineraryOp[];
  itinerary: Itinerary;
  rows: ReplanRow[];
  /** Stops already on the next day that have to move to make room there. */
  nextDayShifts: TimeChange[];
  issues: ReplanIssue[];
  /** Why it cannot be applied as it stands. */
  blocker: string | null;
  /** False when the plan already absorbs the delay. */
  changed: boolean;
}

interface Found extends Omit<ReplanIssue, 'choice'> {
  fallback: Choice | null;
  /** For a collision: the booked stop it runs into. */
  anchorId?: string;
}

interface Simulation {
  ops: ItineraryOp[];
  itinerary: Itinerary;
  found: Found[];
}

interface Context {
  request: ReplanRequest;
  day: DayPlan;
  stops: DayStop[];
  startIndex: number;
  candidates: DayStop[];
  next: DayPlan | undefined;
  dayEnd: number;
}

const quoted = (title: string) => `“${title}”`;
const clock = (minute: number) => formatTime(minute >= MINUTES_PER_DAY ? minute - MINUTES_PER_DAY : minute);

function dayNumbered(itinerary: Itinerary, dayNumber: number): DayPlan | undefined {
  return itinerary.days.find((d) => d.dayNumber === dayNumber);
}

/** Start and end of every stop of a day, on its timeline. */
function spans(day: DayPlan): Map<string, { start: number; end: number; activity: Activity }> {
  const starts = timelineStarts(day.activities);
  return new Map(
    day.activities.map((activity, i) => {
      const start = starts[i] ?? 0;
      return [activity.id, { start, end: start + activity.durationMinutes, activity }] as const;
    }),
  );
}

/**
 * Sets stop times, in an order that never leaves the list contradicting itself half way (which would
 * make the reducer move stops around): later times from the back, earlier ones from the front.
 */
function timeOps(day: DayPlan, times: ReadonlyMap<string, string>): ItineraryOp[] {
  const starts = timelineStarts(day.activities);
  const items = day.activities.flatMap((activity, i) => {
    const time = times.get(activity.id);
    if (time === undefined) return [];
    const [h = 0, m = 0] = time.split(':').map(Number);
    const wanted = h * 60 + m;
    const old = starts[i] ?? 0;
    const target = old >= MINUTES_PER_DAY && wanted < 12 * 60 ? wanted + MINUTES_PER_DAY : wanted;
    return [{ id: activity.id, time, shift: target - old }];
  });
  const later = items.filter((item) => item.shift > 0).reverse();
  const earlier = items.filter((item) => item.shift < 0);
  const same = items.filter((item) => item.shift === 0);
  return [...later, ...earlier, ...same].map((item) => ({
    op: 'update_activity',
    activityId: item.id,
    patch: { time: item.time },
  }));
}

/** Asks for every stop of the day at the time it already has, so that nothing is pulled earlier. */
function holdOps(day: DayPlan, except: ReadonlySet<string> = new Set()): ItineraryOp[] {
  return day.activities
    .filter((a) => !except.has(a.id))
    .map((a) => ({ op: 'update_activity', activityId: a.id, patch: { time: a.time } }));
}

/**
 * Gives a stop that has just been moved to a later day (`soFar` does the move) a time there: about
 * its usual one, where it disturbs nothing booked, overlaps least and pushes the fewest other stops.
 */
function placeOnDay(
  base: Itinerary,
  soFar: ItineraryOp[],
  activity: Activity,
  wanted: number,
  dayNumber: number,
  /** Moved stops still waiting for a time of their own: they do not count against this one. */
  unplaced: ReadonlySet<string>,
  booked: ReadonlySet<string>,
  preferences: TravelPreferences | undefined,
): ItineraryOp[] {
  const options = { preferences };
  const current = applyOps(base, soFar, options).itinerary;
  const target = dayNumbered(current, dayNumber)!;
  const others = {
    ...target,
    activities: target.activities.filter((a) => a.id !== activity.id && !unplaced.has(a.id)),
  };
  const before = spans(others);
  const usual = wanted % MINUTES_PER_DAY;
  const free = findFreeSlots(others, {
    dayStart: preferences?.dayStart,
    dayEnd: preferences?.dayEnd,
    minMinutes: activity.durationMinutes,
  }).map((slot) =>
    roundUpMinutes(Math.min(Math.max(usual, slot.startMin), slot.endMin - activity.durationMinutes), ROUND),
  );

  // The move put it at the end of the day, and a time it already has asks the reducer for nothing:
  // it has to be set in among the others by hand. Left at the end is always worth trying too.
  const rest = target.activities.filter((a) => a.id !== activity.id);
  const starts = timelineStarts(rest);
  const among = (at: number): ItineraryOp => {
    const next = starts.findIndex((start) => (start ?? 0) > at);
    const toIndex = next === -1 ? rest.length : next;
    return { op: 'move_activity', activityId: activity.id, toDayNumber: dayNumber, toIndex };
  };
  // A stop after midnight belongs at the end of that day's night: set in by its time it would head
  // the list and be read as the morning, which is the night the traveler is still in.
  const times = wanted < MINUTES_PER_DAY ? [...new Set([usual, ...free])] : [];
  const tries = [
    { at: usual, order: [] as ItineraryOp[] },
    ...times.map((at) => ({ at, order: [among(at)] })),
  ];

  let best: { ops: ItineraryOp[]; score: number[] } | null = null;
  for (const { at, order } of tries) {
    const ops: ItineraryOp[] = [
      ...soFar,
      ...order,
      { op: 'update_activity', activityId: activity.id, patch: { time: formatTime(at) } },
      ...holdOps(target, new Set([activity.id])),
    ];
    const after = spans(dayNumbered(applyOps(base, ops, options).itinerary, dayNumber)!);
    const placed = after.get(activity.id)!;
    let disturbed = 0;
    let pushed = 0;
    for (const [id, was] of before) {
      const is = after.get(id);
      if (!is || is.start === was.start) continue;
      pushed += 1;
      if (fixedReason(was.activity, booked)) disturbed += 1;
    }
    const overlaps = [...before.keys()].filter((id) => {
      const other = after.get(id);
      return other !== undefined && other.start < placed.end && placed.start < other.end;
    }).length;
    const score = [disturbed, overlaps, pushed, Math.abs(placed.start - usual)];
    if (!best || lexicographicallyLess(score, best.score)) best = { ops, score };
  }
  // `usual` is always tried, so there is always a placement.
  return best!.ops;
}

function lexicographicallyLess(a: number[], b: number[]): boolean {
  const i = a.findIndex((value, index) => value !== b[index]);
  return i !== -1 && (a[i] ?? 0) < (b[i] ?? 0);
}

/** The order of the day after "do it after the booking" decisions. */
function reorderedAfter(order: string[], anchors: ReadonlyMap<string, string>): string[] {
  let result = order;
  for (const [id, anchor] of anchors) {
    if (!result.includes(id) || !result.includes(anchor)) continue;
    const without = result.filter((other) => other !== id);
    const at = without.indexOf(anchor);
    if (result.indexOf(id) > result.indexOf(anchor)) continue;
    result = [...without.slice(0, at + 1), id, ...without.slice(at + 1)];
  }
  return result;
}

/** The latest free stretch ending by `by`, no longer than `wanted`. */
function latestGap(
  taken: ReadonlyArray<{ from: number; to: number }>,
  by: number,
  wanted: number,
): { at: number; minutes: number } | null {
  const free = (at: number) => !taken.some((t) => at + ROUND > t.from && at < t.to);
  for (let end = by; end >= ROUND; end -= ROUND) {
    if (!free(end - ROUND)) continue;
    let at = end - ROUND;
    while (at >= ROUND && end - at < wanted && free(at - ROUND)) at -= ROUND;
    return { at, minutes: end - at };
  }
  return null;
}

/** Starting from now means leaving the stop that is still under way. */
function cutShort({ request, stops, startIndex }: Context): DayStop | undefined {
  const previous = stops[startIndex - 1];
  return request.mode.kind === 'now' && previous?.status === 'current' && !previous.fixed
    ? previous
    : undefined;
}

function travelToStart(context: Context): number {
  const { request, stops, startIndex } = context;
  if (request.travelToStart !== undefined) return request.travelToStart;
  const start = stops[startIndex];
  const previous = stops[startIndex - 1];
  if (!start || !previous || start.status === 'current') return 0;
  return legMinutes(previous.activity, DEFAULT_TRAVEL);
}

/** The earliest the first re-timed stop can begin. */
function startFloor(context: Context): number {
  const { request, stops, startIndex } = context;
  const start = stops[startIndex]!;
  const now = roundUpMinutes(request.nowMin, ROUND);
  return request.mode.kind === 'late'
    ? Math.max(start.start + request.mode.delayMinutes, now)
    : roundUpMinutes(now + travelToStart(context), ROUND);
}

function simulate(
  context: Context,
  choices: ReadonlyMap<string, Choice>,
  anchors: ReadonlyMap<string, string>,
  lengths: ReadonlyMap<string, number>,
): Simulation {
  const { request, stops, startIndex, candidates, next } = context;
  const { itinerary, preferences, bookedIds, dayNumber } = request;
  const options = { preferences };
  const chosen = (stop: DayStop) => (stop.fixed ? undefined : choices.get(stop.activity.id));

  const skipped = candidates.filter((s) => chosen(s) === 'skip').map((s) => s.activity.id);
  const moved = next ? candidates.filter((s) => chosen(s) === 'tomorrow') : [];
  const leaving = new Set([...skipped, ...moved.map((s) => s.activity.id)]);

  const first: ItineraryOp[] = skipped.map((activityId) => ({ op: 'remove_activity', activityId }));
  for (const stop of candidates) {
    const minutes = lengths.get(stop.activity.id);
    if (chosen(stop) !== 'shorten' || minutes === undefined) continue;
    first.push({
      op: 'update_activity',
      activityId: stop.activity.id,
      patch: { durationMinutes: minutes },
    });
  }
  // A stop ticked off early is over by now, and so is the one being left to start from now. One
  // whose time was still to come is set down before now, in a gap where it is in nobody's way.
  const now = roundUpMinutes(request.nowMin, ROUND);
  const taken = stops
    .filter((s) => s.start < now || (s.fixed && s.status !== 'done'))
    .map((s) => ({ from: s.start - DEFAULT_TRAVEL, to: s.end + DEFAULT_TRAVEL }));
  const setBack = new Map<string, number>();
  for (const stop of stops) {
    const over = stop.status === 'done' || stop === cutShort(context);
    if (!over || stop.end <= now || stop.activity.isLocked || stop.activity.type === 'blocked') continue;
    const { id, durationMinutes } = stop.activity;
    if (stop.start < now) {
      first.push({
        op: 'update_activity',
        activityId: id,
        patch: { durationMinutes: Math.max(ROUND, now - stop.start) },
      });
      continue;
    }
    const gap = latestGap(taken, now, durationMinutes);
    if (!gap) continue;
    taken.push({ from: gap.at - DEFAULT_TRAVEL, to: gap.at + gap.minutes + DEFAULT_TRAVEL });
    setBack.set(id, gap.at);
    first.push({
      op: 'update_activity',
      activityId: id,
      patch: { time: clock(gap.at), durationMinutes: gap.minutes },
    });
  }
  for (const stop of moved) {
    first.push({ op: 'move_activity', activityId: stop.activity.id, toDayNumber: next!.dayNumber });
  }

  // Nothing can be re-timed to before the floor, so a booking that begins before it comes first,
  // in time order with everything else that is over by then. A stop ticked off that could not be
  // set back keeps its place among the rest of the day.
  const floor = startFloor(context);
  const startsAt = (stop: DayStop) => setBack.get(stop.activity.id) ?? stop.start;
  const behind = (stop: DayStop) =>
    (stop.fixed !== undefined && stop.start < floor) || (stop.status === 'done' && startsAt(stop) < floor);
  const past = [...stops.slice(0, startIndex), ...stops.slice(startIndex).filter(behind)].sort(
    (a, b) => startsAt(a) - startsAt(b),
  );
  const kept = [...past, ...stops.slice(startIndex).filter((s) => !behind(s))]
    .map((s) => s.activity.id)
    .filter((id) => !leaving.has(id));
  const order = reorderedAfter(kept, anchors);
  const unordered = dayNumbered(
    applyOps(itinerary, first, { ...options, retime: false }).itinerary,
    dayNumber,
  )!;
  if (order.some((id, i) => unordered.activities[i]?.id !== id)) {
    first.push({ op: 'reorder_day', dayNumber, activityIds: order });
  }
  const arranged = dayNumbered(
    applyOps(itinerary, first, { ...options, retime: false }).itinerary,
    dayNumber,
  )!;

  const remaining = new Set(candidates.map((s) => s.activity.id));
  const fixedIds = arranged.activities
    .filter((a) => !remaining.has(a.id) || fixedReason(a, bookedIds))
    .map((a) => a.id);
  const notBefore: Record<string, string> = {};
  for (const stop of candidates) {
    const id = stop.activity.id;
    if (id === request.startId) notBefore[id] = clock(floor);
    else if (request.mode.kind === 'late' || TIME_BOUND.has(stop.activity.type)) {
      notBefore[id] = stop.activity.time;
    } else if (now < MINUTES_PER_DAY || stop.start >= MINUTES_PER_DAY) {
      // Pulled earlier, but never into the past: behind a booking that stays, nothing else says so.
      notBefore[id] = clock(Math.min(stop.start, now));
    }
  }
  const retimed = () => retimeDay(arranged, { dayStart: clock(floor), notBefore, fixedIds }).day;
  let planned = retimed();
  // Pulled earlier than a place opens: wait for the doors instead.
  for (let round = 0; request.mode.kind === 'now' && round < candidates.length; round++) {
    const at = spans(planned);
    let waits = false;
    for (const stop of candidates) {
      const id = stop.activity.id;
      const start = at.get(id)?.start;
      if (start === undefined || start >= stop.start) continue;
      const check = checkOpen(request.hours?.[id], context.day.date, start, stop.activity.durationMinutes);
      const opens = check.status === 'closed' ? check.opensAtMin : undefined;
      if (opens === undefined || opens <= start || opens > stop.start) continue;
      notBefore[id] = clock(opens);
      waits = true;
    }
    if (!waits) break;
    planned = retimed();
  }
  const times = new Map(planned.activities.map((a) => [a.id, a.time]));

  let ops = [...first, ...timeOps(arranged, times)];
  // Each moved stop finds its own place on the next day, one after the other.
  for (const [i, stop] of moved.entries()) {
    ops = placeOnDay(
      itinerary,
      ops,
      stop.activity,
      stop.start,
      next!.dayNumber,
      new Set(moved.slice(i + 1).map((s) => s.activity.id)),
      bookedIds,
      preferences,
    );
  }

  const result = applyOps(itinerary, ops, options).itinerary;
  return { ops, itinerary: result, found: detect(context, planned, result, moved) };
}

/** Everything in a simulated day that no longer fits, with the ways out. */
function detect(context: Context, planned: DayPlan, result: Itinerary, moved: DayStop[]): Found[] {
  const { request, day, stops, candidates, next, dayEnd } = context;
  const hours = request.hours ?? {};
  const original = new Map(stops.map((s) => [s.activity.id, s]));
  const remaining = new Set(candidates.map((s) => s.activity.id));
  const list = planned.activities;
  const times = spans(planned);
  const found: Found[] = [];
  const later = next !== undefined;

  const shortened = (stop: DayStop, available: number): number | undefined => {
    const fits = Math.floor(available / ROUND) * ROUND;
    const least = Math.max(SHORTEST_VISIT, Math.ceil(stop.activity.durationMinutes / 2));
    return fits >= least && fits < stop.activity.durationMinutes ? fits : undefined;
  };
  const report = (
    stop: DayStop,
    issue: Pick<Found, 'kind' | 'message' | 'options' | 'fallback' | 'anchorId' | 'shortenTo'>,
  ) => {
    if (found.some((f) => f.activityId === stop.activity.id)) return;
    found.push({ activityId: stop.activity.id, title: stop.activity.title, ...issue });
  };
  const choicesFor = (...options: Array<Choice | false | undefined>): Choice[] =>
    options.filter((o): o is Choice => typeof o === 'string');

  // What runs into something that cannot move.
  let blockStart = 0;
  list.forEach((fixed, k) => {
    if (!fixedReason(fixed, request.bookedIds)) return;
    const fixedStart = times.get(fixed.id)!.start;
    for (let j = blockStart; j < k; j++) {
      const activity = list[j]!;
      const stop = original.get(activity.id);
      if (!stop || !remaining.has(activity.id) || stop.fixed) continue;
      const span = times.get(activity.id)!;
      const travel = j === k - 1 ? legMinutes(activity, DEFAULT_TRAVEL) : 0;
      if (span.end + travel <= fixedStart) continue;
      const departure =
        fixed.type === 'transport' || (fixed.type === 'logistics' && !later && k === list.length - 1);
      const shortenTo = shortened(stop, fixedStart - travel - span.start);
      const fixedEnd = fixedStart + fixed.durationMinutes;
      // Going after the booking is only a way out while it leaves the visit before midnight.
      const canFollow =
        !departure &&
        fixedEnd < MINUTES_PER_DAY &&
        (activity.type === 'nightlife' || fixedEnd + activity.durationMinutes <= MINUTES_PER_DAY);
      const anotherMeal = activity.type === 'food' && fixedEnd - stop.start > LATEST_MEAL_SHIFT;
      report(stop, {
        kind: 'collision',
        message: `${quoted(stop.activity.title)} would run into ${quoted(fixed.title)} at ${fixed.time}, which stays put.`,
        options: choicesFor(
          canFollow && 'after',
          later && 'tomorrow',
          'skip',
          shortenTo !== undefined && 'shorten',
        ),
        fallback: !canFollow ? (later ? 'tomorrow' : null) : anotherMeal ? null : 'after',
        anchorId: fixed.id,
        ...(shortenTo === undefined ? {} : { shortenTo }),
      });
    }
    blockStart = k + 1;
  });

  // What closes too early, or ends after the day should.
  for (const activity of list) {
    const stop = original.get(activity.id);
    if (!stop || !remaining.has(activity.id) || stop.fixed) continue;
    const span = times.get(activity.id)!;
    const name = quoted(stop.activity.title);

    const intoNight = span.end > MINUTES_PER_DAY && stop.end <= MINUTES_PER_DAY;
    const outOfDay = intoNight && activity.type !== 'nightlife';
    const fallback: Choice | null = !outOfDay ? 'keep' : later ? 'tomorrow' : null;

    const opening = hours[activity.id];
    const shifted = span.start !== stop.start;
    const check = shifted ? checkOpen(opening, day.date, span.start, activity.durationMinutes) : null;
    if (check?.status === 'closed') {
      report(stop, {
        kind: 'closed',
        message:
          check.opensAtMin === undefined
            ? `${name} is closed at ${clock(span.start)}.`
            : `${name} is closed at ${clock(span.start)}; it opens at ${clock(check.opensAtMin)}.`,
        options: choicesFor('keep', later && 'tomorrow', 'skip'),
        fallback,
      });
      continue;
    }
    if (check?.status === 'partial' && check.closesAtMin !== undefined) {
      const shortenTo = shortened(stop, check.closesAtMin - span.start);
      report(stop, {
        kind: 'closes-early',
        message: `${name} closes at ${clock(check.closesAtMin)}, before your visit would end at ${clock(span.end)}.`,
        options: choicesFor('keep', shortenTo !== undefined && 'shorten', later && 'tomorrow', 'skip'),
        fallback,
        ...(shortenTo === undefined ? {} : { shortenTo }),
      });
      continue;
    }

    if (intoNight) {
      report(stop, {
        kind: 'past-midnight',
        message: `${name} would run past midnight.`,
        options: choicesFor('keep', later && 'tomorrow', 'skip'),
        fallback,
      });
      continue;
    }

    if (span.end > dayEnd && stop.end <= dayEnd) {
      const shortenTo = shortened(stop, dayEnd - span.start);
      report(stop, {
        kind: 'day-end',
        message: `${name} would end at ${clock(span.end)}, after your day is meant to end at ${clock(dayEnd)}.`,
        options: choicesFor('keep', shortenTo !== undefined && 'shorten', later && 'tomorrow', 'skip'),
        fallback: 'keep',
        ...(shortenTo === undefined ? {} : { shortenTo }),
      });
    }
  }

  // A moved stop may be shut on its new day.
  if (next) {
    const target = dayNumbered(result, next.dayNumber);
    const placed = target ? spans(target) : new Map<string, never>();
    for (const stop of moved) {
      const span = placed.get(stop.activity.id);
      if (!span) continue;
      const check = checkOpen(hours[stop.activity.id], next.date, span.start, stop.activity.durationMinutes);
      if (check.status !== 'closed') continue;
      report(stop, {
        kind: 'closed',
        message: `${quoted(stop.activity.title)} is closed the next day at ${clock(span.start)}.`,
        options: [],
        fallback: null,
      });
    }
  }
  return found;
}

/** Stops that were meant to stay exactly where they were, and did not. */
function disturbed(
  request: Pick<ReplanRequest, 'bookedIds' | 'doneIds'>,
  result: Itinerary,
  days: ReadonlyArray<DayPlan>,
  removed: ReadonlySet<string>,
): string | null {
  for (const day of days) {
    const after = dayNumbered(result, day.dayNumber);
    for (const activity of day.activities) {
      const reason = fixedReason(activity, request.bookedIds);
      if (!reason || request.doneIds.has(activity.id) || removed.has(activity.id)) continue;
      const is = after?.activities.find((a) => a.id === activity.id);
      if (!is || is.time !== activity.time) {
        const why = reason === 'locked' ? 'locked' : reason === 'blocked' ? 'blocked time' : 'booked';
        return `This would move ${quoted(activity.title)}, which is ${why}. Choose differently for the stops around it.`;
      }
    }
  }
  return null;
}

/** The stops of `day` that are on it afterwards too, at another time. */
function shiftedStops(day: DayPlan | undefined, result: Itinerary): TimeChange[] {
  if (!day) return [];
  const after = dayNumbered(result, day.dayNumber);
  return day.activities.flatMap(({ id, title, time }) => {
    const is = after?.activities.find((a) => a.id === id);
    return is && is.time !== time ? [{ activityId: id, title, before: time, after: is.time }] : [];
  });
}

/** `null` when there is nothing to re-time from that stop. */
export function planReplan(request: ReplanRequest): Replan | null {
  const day = dayNumbered(request.itinerary, request.dayNumber);
  if (!day) return null;
  const stops = dayStops(day, request.nowMin, request.doneIds, request.bookedIds);
  const startIndex = stops.findIndex((s) => s.activity.id === request.startId);
  if (startIndex === -1) return null;
  const candidates = stops.slice(startIndex).filter((s) => s.status !== 'done');
  if (candidates.length === 0) return null;

  const firstStart = Math.min(...stops.map((s) => s.start));
  const context: Context = {
    request,
    day,
    stops,
    startIndex,
    candidates,
    next: followingDay(request.itinerary, request.dayNumber),
    dayEnd: dayEndMinutes(request.preferences?.dayEnd ?? DEFAULT_DAY_END, firstStart) ?? MINUTES_PER_DAY,
  };

  // A stop planned for before midnight cannot be given a time after it: the plan would read it as
  // the small hours of the same morning.
  const first = candidates[0]!;
  if (first.start < MINUTES_PER_DAY && !first.fixed && startFloor(context) >= MINUTES_PER_DAY) {
    return {
      ops: [],
      itinerary: request.itinerary,
      rows: [],
      nextDayShifts: [],
      issues: [],
      changed: false,
      blocker: `${quoted(first.activity.title)} would start after midnight, which cannot be planned here. Start from a later stop, or skip this one.`,
    };
  }

  const user = request.choices ?? {};
  const issues = new Map<string, Found>();
  const choices = new Map<string, Choice>();
  const anchors = new Map<string, string>();
  const lengths = new Map<string, number>();
  /** Stops waiting for a decision. They are left out of the preview, so that they push nothing. */
  const waiting = new Set<string>();
  /** What is wrong with a way out in its turn, by stop and choice. */
  const notes = new Map<string, string>();
  /** Ways out that turned out to be none, being closed or past midnight: only taken when asked for. */
  const failed = new Set<string>();
  const fallbackFor = ({ activityId, fallback, options }: Found): Choice | null => {
    if (fallback === null || !failed.has(`${activityId} ${fallback}`)) return fallback;
    return options.includes('tomorrow') && !failed.has(`${activityId} tomorrow`) ? 'tomorrow' : null;
  };

  // First as the new times would have it with nothing decided, so that every issue stays on the
  // list even once a choice has taken its stop out of the day.
  let simulation = simulate(context, choices, anchors, lengths);
  for (let round = 0; round < 4 * candidates.length + 4; round++) {
    let changed = false;
    // One stop at a time makes way for each booking, and for midnight: that may be enough for those
    // behind it.
    const cleared = new Set<string>();
    for (const issue of simulation.found) {
      const id = issue.activityId;
      const anchor = issue.kind === 'collision' ? issue.anchorId : undefined;
      const queue = anchor ?? (issue.fallback === 'keep' ? undefined : 'midnight');
      if (queue !== undefined && cleared.has(queue)) continue;
      const before = `${choices.get(id)} ${anchors.get(id)}`;
      const made = choices.get(id);
      // Once a stop in between has made way, the way to the booking counts too: cut further then.
      if (issue.shortenTo !== undefined && issue.shortenTo < (lengths.get(id) ?? Infinity)) {
        lengths.set(id, issue.shortenTo);
        if (made === 'shorten') changed = true;
      }
      if (made !== undefined && made !== 'keep' && issue.kind !== 'collision') {
        notes.set(`${id} ${made}`, issue.message);
        const none = issue.kind === 'closed' || issue.fallback !== 'keep';
        if (!none || user[id] === made) continue;
        failed.add(`${id} ${made}`);
      } else {
        issues.set(id, { ...issues.get(id), ...issue });
      }
      const about = issues.get(id)!;
      const wanted = Object.hasOwn(user, id) && about.options.includes(user[id]!) ? user[id]! : null;
      const choice = wanted ?? fallbackFor(about);
      if (choice === null) {
        if (!waiting.has(id)) {
          waiting.add(id);
          choices.set(id, 'skip');
          anchors.delete(id);
          changed = true;
          if (queue !== undefined) cleared.add(queue);
        }
        continue;
      }
      if (waiting.has(id)) continue;
      if (made !== choice) {
        // A settled way out is only replaced by the traveler's, or when it turns out to be none.
        const settled = made !== undefined && made !== 'keep' && !failed.has(`${id} ${made}`);
        if (settled && wanted === null && issue.kind !== 'collision') continue;
        choices.set(id, choice);
        changed = true;
      }
      if (choice === 'after' && about.anchorId && anchors.get(id) !== about.anchorId) {
        anchors.set(id, about.anchorId);
        changed = true;
      }
      if (choice !== 'after' && anchors.delete(id)) changed = true;
      if (queue !== undefined && choice !== 'keep' && before !== `${choices.get(id)} ${anchors.get(id)}`) {
        cleared.add(queue);
      }
    }
    if (!changed) break;
    simulation = simulate(context, choices, anchors, lengths);
  }

  const result = simulation.itinerary;
  const today = dayNumbered(result, request.dayNumber)!;
  const afterDay = spans(today);
  const nextAfter = context.next ? dayNumbered(result, context.next.dayNumber) : undefined;

  const left = cutShort(context);
  const rows: ReplanRow[] = [...(left ? [left] : []), ...candidates].map((stop) => {
    const { activity } = stop;
    if (waiting.has(activity.id)) {
      return {
        activityId: activity.id,
        title: activity.title,
        before: activity.time,
        after: null,
        minutes: activity.durationMinutes,
        shortened: false,
        fate: 'undecided',
      };
    }
    const here = afterDay.get(activity.id)?.activity;
    const there = here ? undefined : nextAfter?.activities.find((a) => a.id === activity.id);
    const is = here ?? there;
    return {
      activityId: activity.id,
      title: activity.title,
      before: activity.time,
      after: is?.time ?? null,
      minutes: is?.durationMinutes ?? activity.durationMinutes,
      shortened: is !== undefined && is.durationMinutes < activity.durationMinutes,
      fate: !is
        ? 'skipped'
        : there
          ? 'tomorrow'
          : stop.fixed
            ? 'held'
            : is.time === activity.time
              ? 'same'
              : 'moved',
      ...(stop.fixed ? { held: stop.fixed } : {}),
    };
  });

  // A stop kept where the new times have it is only worth a word while something is wrong there.
  const standing = new Set(simulation.found.map((issue) => issue.activityId));
  const list: ReplanIssue[] = [...issues.values()].flatMap((issue) => {
    const id = issue.activityId;
    const choice = waiting.has(id) ? null : (choices.get(id) ?? null);
    if (choice === 'keep' && !standing.has(id)) return [];
    const note = choice === null ? undefined : notes.get(`${id} ${choice}`);
    return {
      activityId: id,
      title: issue.title,
      kind: issue.kind,
      message: note === undefined ? issue.message : `${issue.message} ${note}`,
      options: issue.options,
      choice,
      ...(issue.shortenTo === undefined ? {} : { shortenTo: issue.shortenTo }),
    };
  });

  const undecided = list.find((issue) => issue.choice === null);
  const removed = new Set(rows.filter((r) => r.fate === 'skipped').map((r) => r.activityId));
  const blocker = undecided
    ? `Choose what to do with ${quoted(undecided.title)}.`
    : disturbed(request, result, context.next ? [day, context.next] : [day], removed);

  return {
    // A plan that may not be applied carries nothing to apply.
    ops: blocker === null ? simulation.ops : [],
    itinerary: result,
    rows,
    nextDayShifts: shiftedStops(context.next, result),
    issues: list,
    blocker,
    changed: rows.some((r) => r.shortened || (r.fate !== 'same' && r.fate !== 'held')),
  };
}

export interface WrapUpRequest {
  itinerary: Itinerary;
  dayNumber: number;
  /** Stops to take off today: to the next day, or out of the plan on the last one. */
  ids: ReadonlySet<string>;
  doneIds: ReadonlySet<string>;
  bookedIds: ReadonlySet<string>;
  preferences?: TravelPreferences;
}

export interface WrapUp {
  ops: ItineraryOp[];
  itinerary: Itinerary;
  /** The day the stops go to; `undefined` on the last day, where they are removed. */
  toDayNumber: number | undefined;
  /** When each stop that goes there would be. */
  arrivals: Record<string, string>;
  /** Stops already on that day that have to move to make room. */
  nextDayShifts: TimeChange[];
  blocker: string | null;
}

/** "I'm done for today": the chosen stops move to the next day in one undoable step. */
export function planWrapUp(request: WrapUpRequest): WrapUp | null {
  const day = dayNumbered(request.itinerary, request.dayNumber);
  if (!day) return null;
  const starts = timelineStarts(day.activities);
  const chosen = day.activities
    .map((activity, i) => ({ activity, start: starts[i] ?? 0 }))
    .filter(({ activity }) => request.ids.has(activity.id) && !fixedReason(activity, request.bookedIds));
  if (chosen.length === 0) return null;

  const { preferences } = request;
  const next = followingDay(request.itinerary, request.dayNumber);
  const leaving = new Set(chosen.map((c) => c.activity.id));
  let ops: ItineraryOp[] = [
    ...chosen.map((c): ItineraryOp =>
      next
        ? { op: 'move_activity', activityId: c.activity.id, toDayNumber: next.dayNumber }
        : { op: 'remove_activity', activityId: c.activity.id },
    ),
    ...holdOps(day, leaving),
  ];
  if (next) {
    for (const [i, { activity, start }] of chosen.entries()) {
      ops = placeOnDay(
        request.itinerary,
        ops,
        activity,
        start,
        next.dayNumber,
        new Set(chosen.slice(i + 1).map((c) => c.activity.id)),
        request.bookedIds,
        preferences,
      );
    }
  }
  const itinerary = applyOps(request.itinerary, ops, { preferences }).itinerary;
  const there = next ? dayNumbered(itinerary, next.dayNumber) : undefined;
  return {
    ops,
    itinerary,
    toDayNumber: next?.dayNumber,
    arrivals: Object.fromEntries(
      (there?.activities ?? []).filter((a) => leaving.has(a.id)).map((a) => [a.id, a.time]),
    ),
    nextDayShifts: shiftedStops(next, itinerary),
    blocker: disturbed(request, itinerary, next ? [day, next] : [day], next ? new Set() : leaving),
  };
}

export interface Insertion {
  ops: ItineraryOp[];
  /** When the new stop starts. */
  time: string;
}

/**
 * Adds a stop to a day as soon after `earliest` as it can go without moving anything booked or
 * locked. `null` when there is no such place for it.
 */
export function planInsert(
  itinerary: Itinerary,
  dayNumber: number,
  activity: NewActivity,
  earliest: number,
  bookedIds: ReadonlySet<string>,
  preferences?: TravelPreferences,
): Insertion | null {
  const day = dayNumbered(itinerary, dayNumber);
  if (!day) return null;
  const known = new Set(day.activities.map((a) => a.id));
  // `earliest` may be past 24:00, on a night that is still going.
  const from = roundUpMinutes(earliest, ROUND);
  const afterBookings = [...spans(day).values()]
    .filter(({ activity: other, end }) => fixedReason(other, bookedIds) && end > from)
    .map(({ end }) => roundUpMinutes(end + DEFAULT_TRAVEL, ROUND));

  for (const at of [from, ...afterBookings]) {
    const ops: ItineraryOp[] = [
      { op: 'add_activity', dayNumber, activity: { ...activity, time: formatTime(at % MINUTES_PER_DAY) } },
      ...holdOps(day),
    ];
    const result = applyOps(itinerary, ops, { preferences }).itinerary;
    if (disturbed({ bookedIds, doneIds: new Set() }, result, [day], new Set())) continue;
    const added = [...spans(dayNumbered(result, dayNumber)!).values()].find((s) => !known.has(s.activity.id));
    // Never earlier than asked: a small-hours time the day would read as this morning is no use.
    if (added && added.start >= from) return { ops, time: added.activity.time };
  }
  return null;
}

/** Operations that take one stop out without moving any other. */
export function skipOps(day: DayPlan, activityId: string): ItineraryOp[] {
  return [{ op: 'remove_activity', activityId }, ...holdOps(day, new Set([activityId]))];
}
