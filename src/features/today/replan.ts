/**
 * Re-timing the rest of a day without a model: running late, starting from now, or calling it a day.
 *
 * The days are worked out here, stop by stop, and turned into ordinary itinerary operations that are
 * applied as they are (`EXACT`), so what is shown is what Apply does, and one Undo takes it back.
 * Locked, booked, blocked and travel stops never move; nothing is dropped unless the traveler says so.
 */

import { checkOpen } from '../../../shared/engine/hours.ts';
import { applyOps } from '../../../shared/engine/ops.ts';
import {
  dayEndMinutes,
  DEFAULT_DAY_END,
  DEFAULT_DAY_START,
  isTimeBound,
  SMALL_HOURS_END,
  timelineStarts,
} from '../../../shared/engine/schedule.ts';
import { formatTime, MINUTES_PER_DAY, parseTime, roundUpMinutes } from '../../../shared/engine/time.ts';
import { getSelectedOption } from '../../../shared/engine/transport.ts';
import { newId } from '../../../shared/id.ts';
import type {
  Activity,
  DayPlan,
  Itinerary,
  OpeningHours,
  TravelPreferences,
} from '../../../shared/schemas.ts';
import type { ItineraryOp, NewActivity } from '../../../shared/ops.ts';
import { dayStops, fixedReason, followingDay, type DayStop, type FixedReason } from './dayModel.ts';
import { estimate } from './leave.ts';

/** The reducer would otherwise re-time the day by its own rules, which know nothing of bookings. */
export const EXACT = { retime: false } as const;

const SHORTEST_VISIT = 15;
const DEFAULT_TRAVEL = 15;
const ROUND = 5;
/** Moved further than this, lunch is another meal and a bar is no night out. */
const SAME_MEAL = 180;
/** Something to visit nearby is for now: put off for longer than this, the traveler is elsewhere. */
const SOON = 180;
/** The last minute that still belongs to a night. */
const LATEST = MINUTES_PER_DAY + SMALL_HOURS_END - 1;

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

/** A stop of a day that is being worked out. */
interface Slot {
  activity: Activity;
  /** When it starts, on the day's timeline. */
  start: number;
  minutes: number;
}

/** What the plan, as it was, says about two stops. */
interface Known {
  /** Minutes from one to the other: the journey in the plan, or an estimate where there is none. */
  journey: (from: Activity, to: Activity) => number;
  /** Whether both are still where the plan has them, one right after the other. */
  untouched: (from: Slot, to: Slot) => boolean;
}

/** Whether a stop has to stay where it is. */
type Held = (activity: Activity) => boolean;

interface Simulation {
  today: Slot[];
  /** The following day, with the stops that move there. */
  later: Slot[];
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
  known: Known;
}

const quoted = (title: string) => `“${title}”`;
const clock = (minute: number) => formatTime(minute >= MINUTES_PER_DAY ? minute - MINUTES_PER_DAY : minute);
const endOf = (slot: Slot) => slot.start + slot.minutes;

function dayNumbered(itinerary: Itinerary, dayNumber: number): DayPlan | undefined {
  return itinerary.days.find((d) => d.dayNumber === dayNumber);
}

function slotsOf(day: DayPlan): Slot[] {
  const starts = timelineStarts(day.activities);
  return day.activities.map((activity, i) => ({
    activity,
    start: starts[i] ?? 0,
    minutes: activity.durationMinutes,
  }));
}

function knownFrom(itinerary: Itinerary, preferences: TravelPreferences | undefined): Known {
  const plan = new Map<string, { slot: Slot; next: Slot | undefined }>();
  for (const slots of itinerary.days.map(slotsOf)) {
    slots.forEach((slot, i) => plan.set(slot.activity.id, { slot, next: slots[i + 1] }));
  }
  return {
    journey: (from, to) => {
      const follows = plan.get(from.id)?.next?.activity.id === to.id;
      const planned = follows ? getSelectedOption(from.leg) : undefined;
      if (planned) return planned.durationMinutes;
      const estimated =
        from.coordinates && to.coordinates
          ? estimate(from.coordinates, to.coordinates, itinerary, preferences)
          : null;
      return estimated?.minutes ?? DEFAULT_TRAVEL;
    },
    untouched: (from, to) => {
      const was = plan.get(from.activity.id);
      return (
        was?.next?.activity.id === to.activity.id &&
        was.slot.start === from.start &&
        was.slot.minutes === from.minutes &&
        was.next.start === to.start
      );
    },
  };
}

interface Rules {
  held: Held;
  known: Known;
  /** The earliest a stop may start, by id. Default: when it starts now. */
  notBefore?: ReadonlyMap<string, number>;
  /** Nothing that moves is given a time before this. */
  now?: number;
}

/**
 * Starts each stop once the one before is over and the way is done, in the order given. Two that
 * both stay where they are keep the gap they have, however tight.
 */
function settle(slots: readonly Slot[], { held, known, notBefore, now = 0 }: Rules): Slot[] {
  const settled: Slot[] = [];
  let busyUntil = 0;
  for (const slot of slots) {
    const previous = settled.at(-1);
    let { start } = slot;
    if (!held(slot.activity)) {
      start = notBefore?.get(slot.activity.id) ?? slot.start;
      if (previous && !known.untouched(previous, { ...slot, start })) {
        const ready = busyUntil + known.journey(previous.activity, slot.activity);
        if (ready > start) start = roundUpMinutes(ready, ROUND);
      }
      if (start !== slot.start) start = Math.min(Math.max(start, now), LATEST);
    }
    busyUntil = Math.max(busyUntil, start + slot.minutes);
    settled.push({ ...slot, start });
  }
  return settled;
}

/** Whether the stop at `i`, or the way from it to the next one, is not over when the one at `k` starts. */
function runsInto(slots: readonly Slot[], i: number, k: number, { journey }: Known): boolean {
  const [slot, later] = [slots[i]!, slots[k]!];
  return endOf(slot) + (i === k - 1 ? journey(slot.activity, later.activity) : 0) > later.start;
}

interface Target {
  dayNumber: number;
  slots: readonly Slot[];
}

/** The operations that turn days of the trip into exactly these, applied as `EXACT`. */
function opsFor(itinerary: Itinerary, targets: readonly Target[]): ItineraryOp[] {
  const ops: ItineraryOp[] = [];
  const wanted = new Map(
    targets.flatMap(({ dayNumber, slots }) =>
      slots.map((slot) => [slot.activity.id, { dayNumber, minutes: slot.minutes }]),
    ),
  );
  const planned = new Map<string, Slot>();
  for (const { dayNumber } of targets) {
    for (const slot of slotsOf(dayNumbered(itinerary, dayNumber)!)) {
      const { id } = slot.activity;
      const to = wanted.get(id);
      planned.set(id, slot);
      if (!to) {
        ops.push({ op: 'remove_activity', activityId: id });
        continue;
      }
      if (to.minutes !== slot.minutes) {
        ops.push({ op: 'update_activity', activityId: id, patch: { durationMinutes: to.minutes } });
      }
      if (to.dayNumber !== dayNumber) {
        ops.push({ op: 'move_activity', activityId: id, toDayNumber: to.dayNumber });
      }
    }
  }

  const putInOrder = () => {
    const now = applyOps(itinerary, ops, EXACT).itinerary;
    for (const { dayNumber, slots } of targets) {
      const activityIds = slots.map((slot) => slot.activity.id);
      const is = dayNumbered(now, dayNumber)?.activities ?? [];
      if (activityIds.some((id, i) => is[i]?.id !== id)) {
        ops.push({ op: 'reorder_day', dayNumber, activityIds });
      }
    }
  };
  putInOrder();
  // The reducer moves a stop whose new time contradicts the list. Later times from the back and
  // earlier ones from the front avoid that; where they cannot (a time after midnight looks like the
  // morning until the evening before it is set), the stop is put back.
  for (const { slots } of targets) {
    const changed = slots.flatMap((slot) => {
      const { id, time } = slot.activity;
      const at = clock(slot.start);
      return at === time ? [] : [{ id, at, shift: slot.start - (planned.get(id)?.start ?? 0) }];
    });
    const later = changed.filter((c) => c.shift > 0).reverse();
    for (const { id, at } of [...later, ...changed.filter((c) => c.shift <= 0)]) {
      ops.push({ op: 'update_activity', activityId: id, patch: { time: at } });
    }
  }
  putInOrder();
  return ops;
}

interface Placing {
  known: Known;
  booked: ReadonlySet<string>;
  hours: Readonly<Record<string, OpeningHours>> | undefined;
  preferences: TravelPreferences | undefined;
}

/**
 * Sets a stop from the day before in among those of a day: where it overlaps nothing, starts between
 * its neighbours and makes nothing run late, is open as far as that is known, pushes the fewest other
 * stops and is nearest to its usual time. `fits` is false when the day is too full for it.
 */
function placeOnDay(
  day: DayPlan,
  slots: readonly Slot[],
  moved: Slot,
  { known, booked, hours, preferences }: Placing,
): { slots: Slot[]; fits: boolean } {
  const { activity, minutes, start: usual } = moved;
  const held: Held = (a) => a.id !== activity.id && fixedReason(a, booked) !== undefined;
  const dayStart = Math.min(usual, parseTime(preferences?.dayStart ?? DEFAULT_DAY_START));
  const dayEnd = dayEndMinutes(preferences?.dayEnd ?? DEFAULT_DAY_END, dayStart) ?? MINUTES_PER_DAY;
  const runsLate = (slot: Slot, was: Slot) => endOf(slot) > Math.max(dayEnd, endOf(was));

  let best: { slots: Slot[]; score: number[] } | null = null;
  for (let index = 0; index <= slots.length; index++) {
    const after = slots[index];
    const until = after ? after.start - known.journey(activity, after.activity) - minutes : Infinity;
    const start = Math.max(index === 0 ? dayStart : 0, Math.min(usual, Math.floor(until / ROUND) * ROUND));
    const settled = settle(slots.toSpliced(index, 0, { activity, minutes, start }), { held, known });
    const placed = settled[index]!;
    const others = settled.toSpliced(index, 1);
    const away = Math.abs(placed.start - usual);
    const outOfOrder =
      placed.start < (settled[index - 1]?.start ?? 0) ||
      placed.start > (settled[index + 1]?.start ?? Infinity);
    const wrong =
      Number(outOfOrder) +
      overlapsIn(settled) -
      overlapsIn(slots) +
      others.filter((o, i) => runsLate(o, slots[i]!)).length +
      Number(runsLate(placed, moved) || (isTimeBound(activity) && away > SAME_MEAL));
    const score = [
      wrong,
      Number(checkOpen(hours?.[activity.id], day.date, placed.start, minutes).status === 'closed'),
      others.filter((o, i) => o.start !== slots[i]!.start).length,
      away,
    ];
    if (!best || lexicographicallyLess(score, best.score)) best = { slots: settled, score };
  }
  return { slots: best!.slots, fits: best!.score[0] === 0 };
}

const overlapsIn = (slots: readonly Slot[]): number =>
  slots.flatMap((a, i) => slots.slice(i + 1).filter((b) => a.start < endOf(b) && b.start < endOf(a))).length;

function lexicographicallyLess(a: number[], b: number[]): boolean {
  const i = a.findIndex((value, index) => value !== b[index]);
  return i !== -1 && (a[i] ?? 0) < (b[i] ?? 0);
}

/** The order of the day after "do it after the booking" decisions. */
function reorderedAfter(order: string[], anchors: ReadonlyMap<string, string>): string[] {
  let result = order;
  // From the back, so that several going after the same booking keep their order.
  for (const id of [...order].reverse()) {
    const anchor = anchors.get(id);
    if (anchor === undefined || result.indexOf(id) > result.indexOf(anchor)) continue;
    const without = result.filter((other) => other !== id);
    const at = without.indexOf(anchor);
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

/** Starting from now means leaving the stop that is still under way, unless the start stays put. */
function cutShort({ request, stops, startIndex }: Context): DayStop | undefined {
  const previous = stops[startIndex - 1];
  return request.mode.kind === 'now' &&
    previous?.status === 'current' &&
    !previous.fixed &&
    !stops[startIndex]?.fixed
    ? previous
    : undefined;
}

function travelToStart({ stops, startIndex, known }: Context): number {
  const start = stops[startIndex];
  const previous = stops[startIndex - 1];
  if (!start || !previous || start.status === 'current') return 0;
  return known.journey(previous.activity, start.activity);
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
  const { request, stops, startIndex, candidates, next, known } = context;
  const { preferences, bookedIds, hours } = request;
  const chosen = (stop: DayStop) => (stop.fixed ? undefined : choices.get(stop.activity.id));
  const moved = next ? candidates.filter((s) => chosen(s) === 'tomorrow') : [];
  const leaving = new Set(
    [...moved, ...candidates.filter((s) => chosen(s) === 'skip')].map((s) => s.activity.id),
  );

  const slots = new Map(slotsOf(context.day).map((slot) => [slot.activity.id, slot]));
  const change = (id: string, patch: Partial<Slot>) => slots.set(id, { ...slots.get(id)!, ...patch });
  for (const stop of candidates) {
    const minutes = lengths.get(stop.activity.id);
    if (chosen(stop) === 'shorten' && minutes !== undefined) change(stop.activity.id, { minutes });
  }
  // A stop ticked off early is over by now, and so is the one being left to start from now. One
  // whose time was still to come is set down before now, in a gap where it is in nobody's way.
  const now = roundUpMinutes(request.nowMin, ROUND);
  const taken = stops
    .filter((s, i) => s.start < now || (s.status !== 'done' && (s.fixed || i < startIndex)))
    .map((s) => ({ from: s.start - DEFAULT_TRAVEL, to: s.end + DEFAULT_TRAVEL }));
  for (const stop of stops) {
    const over = stop.status === 'done' || stop === cutShort(context);
    if (!over || stop.end <= now || stop.activity.isLocked || stop.activity.type === 'blocked') continue;
    const { id, durationMinutes } = stop.activity;
    if (stop.start < now || stop.status !== 'done') {
      change(id, { minutes: Math.max(ROUND, now - stop.start) });
      continue;
    }
    const gap = latestGap(taken, now, durationMinutes);
    if (!gap) continue;
    taken.push({ from: gap.at - DEFAULT_TRAVEL, to: gap.at + gap.minutes + DEFAULT_TRAVEL });
    change(id, { start: gap.at, minutes: gap.minutes });
  }

  // Nothing can be re-timed to before the floor, so a booking that begins before it comes first,
  // in time order with everything else that is over by then. A stop ticked off that could not be
  // set back keeps its place among the rest of the day.
  const floor = startFloor(context);
  const startOf = (stop: DayStop) => slots.get(stop.activity.id)!.start;
  const behind = (stop: DayStop) =>
    (stop.fixed !== undefined && stop.start < floor) || (stop.status === 'done' && startOf(stop) < floor);
  const past = [...stops.slice(0, startIndex), ...stops.slice(startIndex).filter(behind)].sort(
    (a, b) => startOf(a) - startOf(b),
  );
  const kept = [...past, ...stops.slice(startIndex).filter((s) => !behind(s))]
    .map((s) => s.activity.id)
    .filter((id) => !leaving.has(id));
  const day = reorderedAfter(kept, anchors).map((id) => slots.get(id)!);

  const remaining = new Set(candidates.map((s) => s.activity.id));
  const notBefore = new Map<string, number>();
  const late = request.mode.kind === 'late';
  for (const { activity, start, status } of candidates) {
    const earliest =
      activity.id === request.startId
        ? floor
        : status === 'earlier'
          ? now
          : late
            ? // also when the stop it starts with is booked and does not take the delay itself
              Math.max(start, floor)
            : isTimeBound(activity)
              ? start
              : Math.min(start, now);
    notBefore.set(activity.id, earliest);
  }
  const rules: Rules = {
    held: (a) => !remaining.has(a.id) || fixedReason(a, bookedIds) !== undefined,
    known,
    notBefore,
    now,
  };
  let today = settle(day, rules);
  // Pulled earlier than a place opens: wait for the doors instead.
  for (let round = 0; request.mode.kind === 'now' && round < candidates.length; round++) {
    let waits = false;
    for (const { activity, start, minutes } of today) {
      const stop = candidates.find((s) => s.activity.id === activity.id);
      if (!stop || start >= stop.start) continue;
      const check = checkOpen(hours?.[activity.id], context.day.date, start, minutes);
      const opens = check.status === 'closed' ? check.opensAtMin : undefined;
      if (opens === undefined || opens <= start || opens > stop.start) continue;
      notBefore.set(activity.id, opens);
      waits = true;
    }
    if (!waits) break;
    today = settle(day, rules);
  }

  // Each moved stop finds its own place on the next day, one after the other.
  let later = next ? slotsOf(next) : [];
  const squeezed = new Set<string>();
  for (const { activity, start } of moved) {
    const slot = { activity, start, minutes: activity.durationMinutes };
    const placed = placeOnDay(next!, later, slot, { known, booked: bookedIds, hours, preferences });
    later = placed.slots;
    if (!placed.fits) squeezed.add(activity.id);
  }
  return { today, later, found: detect(context, today, later, moved, squeezed) };
}

/** Everything in a simulated day that no longer fits, with the ways out. */
function detect(
  context: Context,
  today: Slot[],
  tomorrow: Slot[],
  moved: DayStop[],
  squeezed: ReadonlySet<string>,
): Found[] {
  const { request, day, candidates, next, dayEnd, known } = context;
  const hours = request.hours ?? {};
  const open = new Map(candidates.filter((s) => !s.fixed).map((s) => [s.activity.id, s]));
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
  today.forEach((fixed, k) => {
    if (!fixedReason(fixed.activity, request.bookedIds)) return;
    for (let i = blockStart; i < k; i++) {
      const slot = today[i]!;
      const { activity } = slot;
      const stop = open.get(activity.id);
      if (!stop || !runsInto(today, i, k, known)) continue;
      // One that is where it was is no closer than the plan has it.
      if (slot.start === stop.start && slot.minutes === activity.durationMinutes) continue;
      const travel = i === k - 1 ? known.journey(activity, fixed.activity) : 0;
      const { type } = fixed.activity;
      const departure = type === 'transport' || (type === 'logistics' && !later && k === today.length - 1);
      const shortenTo = shortened(stop, fixed.start - travel - slot.start);
      const fixedEnd = endOf(fixed);
      // Going after the booking is only a way out while it leaves the visit before midnight.
      const canFollow =
        !departure &&
        fixedEnd < MINUTES_PER_DAY &&
        (activity.type === 'nightlife' || fixedEnd + activity.durationMinutes <= MINUTES_PER_DAY);
      const anotherMeal = activity.type === 'food' && fixedEnd - stop.start > SAME_MEAL;
      report(stop, {
        kind: 'collision',
        message: `${quoted(activity.title)} would run into ${quoted(fixed.activity.title)} at ${fixed.activity.time}, which stays put.`,
        options: choicesFor(
          canFollow && 'after',
          later && 'tomorrow',
          'skip',
          shortenTo !== undefined && 'shorten',
        ),
        fallback: !canFollow ? (later ? 'tomorrow' : null) : anotherMeal ? null : 'after',
        anchorId: fixed.activity.id,
        ...(shortenTo === undefined ? {} : { shortenTo }),
      });
    }
    blockStart = k + 1;
  });

  // What closes too early, or ends after the day should.
  for (const slot of today) {
    const { activity, start } = slot;
    const stop = open.get(activity.id);
    if (!stop) continue;
    const end = endOf(slot);
    const name = quoted(activity.title);

    const intoNight = end > MINUTES_PER_DAY && stop.end <= MINUTES_PER_DAY;
    const outOfDay = intoNight && activity.type !== 'nightlife';
    const fallback: Choice | null = !outOfDay ? 'keep' : later ? 'tomorrow' : null;

    const check = start === stop.start ? null : checkOpen(hours[activity.id], day.date, start, slot.minutes);
    if (check?.status === 'closed') {
      report(stop, {
        kind: 'closed',
        message:
          check.opensAtMin === undefined
            ? `${name} is closed at ${clock(start)}.`
            : `${name} is closed at ${clock(start)}; it opens at ${clock(check.opensAtMin)}.`,
        options: choicesFor('keep', later && 'tomorrow', 'skip'),
        fallback,
      });
      continue;
    }
    if (check?.status === 'partial' && check.closesAtMin !== undefined) {
      const shortenTo = shortened(stop, check.closesAtMin - start);
      report(stop, {
        kind: 'closes-early',
        message: `${name} closes at ${clock(check.closesAtMin)}, before your visit would end at ${clock(end)}.`,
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

    if (end > dayEnd && stop.end <= dayEnd) {
      const shortenTo = shortened(stop, dayEnd - start);
      report(stop, {
        kind: 'day-end',
        message: `${name} would end at ${clock(end)}, after your day is meant to end at ${clock(dayEnd)}.`,
        options: choicesFor('keep', shortenTo !== undefined && 'shorten', later && 'tomorrow', 'skip'),
        fallback: 'keep',
        ...(shortenTo === undefined ? {} : { shortenTo }),
      });
    }
  }

  // The next day may be full, or a moved stop shut then.
  for (const { activity } of moved) {
    const slot = tomorrow.find((s) => s.activity.id === activity.id);
    if (!slot || !next) continue;
    const closed = checkOpen(hours[activity.id], next.date, slot.start, slot.minutes).status === 'closed';
    if (!closed && !squeezed.has(activity.id)) continue;
    const name = quoted(activity.title);
    report(open.get(activity.id)!, {
      kind: closed ? 'closed' : 'day-end',
      message: closed
        ? `${name} is closed the next day at ${clock(slot.start)}.`
        : `The next day is full: ${name} would be at ${clock(slot.start)}.`,
      options: [],
      fallback: null,
    });
  }
  return found;
}

/** The stops of `day` that are on it afterwards too, at another time. */
function shiftedStops(day: DayPlan | undefined, after: readonly Slot[]): TimeChange[] {
  return (day?.activities ?? []).flatMap(({ id, title, time }) => {
    const slot = after.find((s) => s.activity.id === id);
    return slot && clock(slot.start) !== time
      ? [{ activityId: id, title, before: time, after: clock(slot.start) }]
      : [];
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
    known: knownFrom(request.itinerary, request.preferences),
  };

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
      // Cut to fit in front of a booking, it still goes after the one before.
      if (choice !== 'after' && choice !== 'shorten' && anchors.delete(id)) changed = true;
      if (queue !== undefined && choice !== 'keep' && before !== `${choices.get(id)} ${anchors.get(id)}`) {
        cleared.add(queue);
      }
    }
    if (!changed) break;
    simulation = simulate(context, choices, anchors, lengths);
  }

  const { today, later } = simulation;
  const left = cutShort(context);
  const rows: ReplanRow[] = [...(left ? [left] : []), ...candidates].map(({ activity, fixed }) => {
    const { id, title, time } = activity;
    const undecided = waiting.has(id);
    const here = today.find((s) => s.activity.id === id);
    const is = here ?? later.find((s) => s.activity.id === id);
    const after = is ? clock(is.start) : null;
    const minutes = is?.minutes ?? activity.durationMinutes;
    return {
      activityId: id,
      title,
      before: time,
      after,
      minutes,
      shortened: minutes < activity.durationMinutes,
      fate: undecided
        ? 'undecided'
        : !is
          ? 'skipped'
          : !here
            ? 'tomorrow'
            : fixed
              ? 'held'
              : after === time
                ? 'same'
                : 'moved',
      ...(fixed ? { held: fixed } : {}),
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
  const ops = opsFor(request.itinerary, [
    { dayNumber: request.dayNumber, slots: today },
    ...(context.next ? [{ dayNumber: context.next.dayNumber, slots: later }] : []),
  ]);
  return {
    // A plan that may not be applied carries nothing to apply.
    ops: undecided ? [] : ops,
    itinerary: applyOps(request.itinerary, ops, EXACT).itinerary,
    rows,
    nextDayShifts: shiftedStops(context.next, later),
    issues: list,
    blocker: undecided ? `Choose what to do with ${quoted(undecided.title)}.` : null,
    changed: rows.some((r) => r.shortened || (r.fate !== 'same' && r.fate !== 'held')),
  };
}

export interface WrapUpRequest {
  itinerary: Itinerary;
  dayNumber: number;
  /** Stops to take off today: to the next day, or out of the plan on the last one. */
  ids: ReadonlySet<string>;
  bookedIds: ReadonlySet<string>;
  /** Opening hours by activity id, where they are known. */
  hours?: Readonly<Record<string, OpeningHours>>;
  preferences?: TravelPreferences;
}

export interface WrapUp {
  ops: ItineraryOp[];
  itinerary: Itinerary;
  /** The day the stops go to; `undefined` on the last day, where they are removed. */
  toDayNumber: number | undefined;
  /** When each stop that goes there would be. One it has no room for is not among them, and stays. */
  arrivals: Record<string, { time: string; closed: boolean }>;
  /** Stops already on that day that have to move to make room. */
  nextDayShifts: TimeChange[];
}

/** "I'm done for today": the chosen stops move to the next day in one undoable step. */
export function planWrapUp(request: WrapUpRequest): WrapUp | null {
  const { itinerary, dayNumber, ids, bookedIds, hours, preferences } = request;
  const day = dayNumbered(itinerary, dayNumber);
  if (!day) return null;
  const held: Held = (a) => fixedReason(a, bookedIds) !== undefined;
  const slots = slotsOf(day);
  const chosen = slots.filter(({ activity }) => ids.has(activity.id) && !held(activity));
  if (chosen.length === 0) return null;

  const next = followingDay(itinerary, dayNumber);
  const on = { known: knownFrom(itinerary, preferences), booked: bookedIds, hours, preferences };
  let later = next ? slotsOf(next) : [];
  const leaving = new Set<string>();
  for (const slot of chosen) {
    const placed = next && placeOnDay(next, later, slot, on);
    if (placed && !placed.fits) continue;
    if (placed) later = placed.slots;
    leaving.add(slot.activity.id);
  }

  const ops = opsFor(itinerary, [
    { dayNumber, slots: slots.filter((slot) => !leaving.has(slot.activity.id)) },
    ...(next ? [{ dayNumber: next.dayNumber, slots: later }] : []),
  ]);
  const goes = later.filter((slot) => leaving.has(slot.activity.id));
  return {
    ops,
    itinerary: applyOps(itinerary, ops, EXACT).itinerary,
    toDayNumber: next?.dayNumber,
    arrivals: Object.fromEntries(
      goes.map(({ activity: { id }, start, minutes }) => [
        id,
        {
          time: clock(start),
          closed: checkOpen(hours?.[id], next!.date, start, minutes).status === 'closed',
        },
      ]),
    ),
    nextDayShifts: shiftedStops(next, later),
  };
}

export interface Insertion {
  ops: ItineraryOp[];
  /** When the new stop starts. */
  time: string;
  /** Stops that have to start later for it. */
  shifts: TimeChange[];
}

/**
 * Adds a stop to a day as soon after `earliest` as it can go without anything running into what is
 * booked or locked. `null` when that is not possible any time soon.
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
  const id = newId('act');
  const add: ItineraryOp = { op: 'add_activity', dayNumber, activity, activityId: id };
  const extended = applyOps(itinerary, [add], EXACT).itinerary;
  const added = dayNumbered(extended, dayNumber)!.activities.find((a) => a.id === id)!;

  const held: Held = (a) => fixedReason(a, bookedIds) !== undefined && a.id !== id;
  const known = knownFrom(itinerary, preferences);
  const slots = slotsOf(day);
  // `earliest` may be past 24:00, on a night that is still going.
  const from = roundUpMinutes(earliest, ROUND);
  const afterFixed = slots
    .filter((slot) => held(slot.activity) && endOf(slot) > from)
    .map((slot) => roundUpMinutes(endOf(slot) + known.journey(slot.activity, added), ROUND))
    .filter((at) => at <= from + SOON);

  for (const at of [from, ...afterFixed]) {
    const later = slots.findIndex((slot) => slot.start > at);
    const index = later === -1 ? slots.length : later;
    const slot = { activity: added, start: at, minutes: added.durationMinutes };
    const settled = settle(slots.toSpliced(index, 0, slot), { held, known });
    const moved = new Set([id, ...shiftedStops(day, settled).map((change) => change.activityId)]);
    const clash = settled.some(
      (fixed, k) =>
        held(fixed.activity) &&
        settled.some((s, i) => i < k && moved.has(s.activity.id) && runsInto(settled, i, k, known)),
    );
    if (clash) continue;
    return {
      ops: [add, ...opsFor(extended, [{ dayNumber, slots: settled }])],
      time: clock(settled[index]!.start),
      shifts: shiftedStops(day, settled),
    };
  }
  return null;
}
