/**
 * The days being planned: how each is timed and ordered, and the deterministic repairs that run
 * before any model is asked (move a stop to when it is open, swap, drop what does not fit).
 */
import {
  centroid,
  haversineMeters,
  isFixedActivity,
  optimizeDayOrder,
} from '../../../shared/engine/index.ts';
import type { Activity, ActivityType, DayPlan, LatLng, TravelLeg } from '../../../shared/schemas.ts';
import type { AppDeps } from '../../types.ts';
import { busyClock, type LookupOptions } from './async.ts';
import type { DayWindow } from './context.ts';
import {
  byDay,
  closedAllDay,
  dayIssues,
  ISSUE_WEIGHTS,
  issueCost,
  scheduleDay,
  type HoursLookup,
  type Issue,
  type Slot,
} from './schedule.ts';
import { estimatedLeg, withLeg, withRoutedLegs, type TravelContext } from './travel.ts';
import { weekdayName } from './prompts.ts';

export interface Rules {
  windowFor: (day: DayPlan) => DayWindow;
  hours: HoursLookup;
  slots: Map<string, Slot>;
  holds: Map<string, number>;
  buffer: number;
  maxStops: number;
  /** Stops that keep their day and time (already over, or under way). */
  frozen: Set<string>;
  /** Stops that are never dropped: must-visits. */
  keep: Set<string>;
}

/** Entries that are not a stop the traveler goes to see; pace limits do not count them. */
export const STRUCTURAL: ReadonlySet<ActivityType> = new Set(['blocked', 'logistics', 'transport']);

const isMeal = (rules: Rules, activity: Activity) => {
  const slot = rules.slots.get(activity.id);
  return slot === 'lunch' || slot === 'dinner' || slot === 'breakfast';
};

const movable = (rules: Rules, activity: Activity) =>
  !isFixedActivity(activity) && !rules.frozen.has(activity.id) && !STRUCTURAL.has(activity.type);

/* Legs ------------------------------------------------------------------------------------------- */

export interface LegBook {
  /** Routed legs where known, map estimates otherwise. */
  apply: (day: DayPlan) => DayPlan;
  /** Asks the routing service for the day's legs as currently ordered. */
  route: (day: DayPlan) => Promise<DayPlan>;
  /** Legs of the last `route` calls that had to be estimated. */
  estimated: () => number;
}

const pair = (from: Activity, to: Activity | undefined) =>
  to ? `${from.id}>${to.id}|${from.place?.id ?? ''}>${to.place?.id ?? ''}` : '';

export function createLegBook(
  deps: AppDeps,
  travel: TravelContext,
  { limits, left = () => Infinity, signal }: Omit<LookupOptions, 'languageCode'>,
): LegBook {
  const clock = busyClock(() => limits.routeStageMs);
  const ms = () => Math.min(clock.left(limits.routingMs), left());
  const routed = new Map<string, TravelLeg>();
  const preferred = new Map<string, TravelLeg['preferredMode']>();
  /** By the two points: thousands of orders are tried, and most of them share their legs. */
  const estimates = new Map<string, TravelLeg | undefined>();
  let estimated = 0;

  function estimate(from: Activity, to: Activity): TravelLeg | undefined {
    const [a, b] = [from.coordinates, to.coordinates];
    if (!a || !b) return undefined;
    const key = `${a.lat},${a.lng}>${b.lat},${b.lng}`;
    if (!estimates.has(key)) estimates.set(key, estimatedLeg(from, to, travel));
    return estimates.get(key);
  }

  /** A mode the traveler chose for this hop survives recomputing it. */
  const choose = (key: string, leg: TravelLeg | undefined): TravelLeg | undefined => {
    const mode = preferred.get(key);
    if (!leg || !mode) return leg;
    const option = leg.options.find((o) => o.mode === mode);
    return { ...leg, preferredMode: mode, ...(option ? { selectedOptionId: option.id } : {}) };
  };

  const apply = (day: DayPlan): DayPlan => {
    day.activities.forEach((activity, i) => {
      const key = pair(activity, day.activities[i + 1]);
      if (key && activity.leg?.preferredMode) preferred.set(key, activity.leg.preferredMode);
    });
    const activities = day.activities.map((activity, i) => {
      const next = day.activities[i + 1];
      const key = pair(activity, next);
      return withLeg(activity, next && choose(key, routed.get(key) ?? estimate(activity, next)));
    });
    return { ...day, activities };
  };

  return {
    apply,
    async route(day) {
      const result = await clock.run(() =>
        withRoutedLegs(deps, day.activities, day.date, travel, ms, signal),
      );
      estimated += result.estimated;
      result.activities.forEach((activity, i) => {
        const key = pair(activity, result.activities[i + 1]);
        if (key && activity.leg) routed.set(key, activity.leg);
      });
      return apply(day);
    },
    estimated: () => estimated,
  };
}

/* Timing ----------------------------------------------------------------------------------------- */

const timing = (rules: Rules, day: DayPlan) => ({
  window: rules.windowFor(day),
  hours: rules.hours,
  holds: rules.holds,
  buffer: rules.buffer,
  fixedIds: [...rules.frozen],
});

export function settle(day: DayPlan, rules: Rules, legs: LegBook): DayPlan {
  return scheduleDay(legs.apply(day), timing(rules, day));
}

export function issuesOf(day: DayPlan, rules: Rules): Issue[] {
  return dayIssues(day, { ...timing(rules, day), slot: (a) => rules.slots.get(a.id) ?? 'any' });
}

const visits = (day: DayPlan) => day.activities.filter((a) => !STRUCTURAL.has(a.type)).length;

const overload = (day: DayPlan, rules: Rules) => Math.max(0, visits(day) - rules.maxStops);

/** What too many stops cost: the least a day can come to, however it is ordered. */
const crowding = (count: number, rules: Rules) => 60 * Math.max(0, count - rules.maxStops);

const dayCost = (day: DayPlan, rules: Rules) =>
  issueCost(issuesOf(day, rules)) + crowding(visits(day), rules);

/** The order that travels least, unless it breaks opening hours or the day window. */
export function orderDay(day: DayPlan, rules: Rules, legs: LegBook, anchor?: LatLng): DayPlan {
  const asProposed = settle(day, rules, legs);
  const best = optimizeDayOrder(day, { start: anchor, end: anchor });
  if (!best.changed) return asProposed;
  const byId = new Map(day.activities.map((a) => [a.id, a]));
  const reordered = settle(
    { ...day, activities: best.activityIds.flatMap((id) => byId.get(id) ?? []) },
    rules,
    legs,
  );
  return dayCost(reordered, rules) <= dayCost(asProposed, rules) ? reordered : asProposed;
}

/* Repair ----------------------------------------------------------------------------------------- */

interface Change {
  stop: Activity;
  /** The days as they would be ordered, not timed yet. */
  days: [index: number, day: DayPlan][];
  /** Lower is better; negative improves the plan. */
  delta: number;
}

interface Board {
  days: DayPlan[];
  /** What each day costs now. */
  costs: number[];
  /** The middle of each day's stops. */
  middles: (LatLng | null)[];
  rules: Rules;
  trials: Trials;
  editable: (day: DayPlan) => boolean;
}

/**
 * Stops a repair may time while it looks for better orders: a second or two of work, during which
 * this server answers nobody else. Only long trips with most days overfull come near it.
 */
const MAX_TIMED_STOPS = 50_000;

interface Trials {
  /** What a day would cost once it is timed. */
  costOf: (day: DayPlan) => number;
  exhausted: () => boolean;
}

/** Remembers every order it was asked about: from one round to the next only a day or two changes. */
function createTrials(rules: Rules, legs: LegBook): Trials {
  const known = new Map<string, number>();
  let timed = 0;
  const costOf = (day: DayPlan): number => {
    const stops = day.activities.map(
      (a) => `${a.id}@${a.time}+${a.durationMinutes}~${rules.holds.get(a.id) ?? ''}`,
    );
    const key = `${day.dayNumber}|${stops.join('|')}`;
    let cost = known.get(key);
    if (cost === undefined) {
      cost = dayCost(settle(day, rules, legs), rules);
      known.set(key, cost);
      timed += day.activities.length;
    }
    return cost;
  };
  return { costOf, exhausted: () => timed >= MAX_TIMED_STOPS };
}

const without = (day: DayPlan, id: string): DayPlan => ({
  ...day,
  activities: day.activities.filter((a) => a.id !== id),
});

const insert = (day: DayPlan, activity: Activity, index: number): DayPlan => ({
  ...day,
  activities: [...day.activities.slice(0, index), activity, ...day.activities.slice(index)],
});

const replaceAt = (day: DayPlan, index: number, activity: Activity): DayPlan => ({
  ...day,
  activities: day.activities.map((a, i) => (i === index ? activity : a)),
});

/** Going to another day costs a little more the further that day's stops are; another city is out. */
function detour(activity: Activity, middle: LatLng | null | undefined): number {
  if (!activity.coordinates || !middle) return 5;
  const km = haversineMeters(activity.coordinates, middle) / 1000;
  return km > 40 ? Number.POSITIVE_INFINITY : 2 + Math.min(20, km);
}

const middleOf = (day: DayPlan) =>
  centroid(day.activities.flatMap((a) => (a.coordinates ? [a.coordinates] : [])));

/**
 * The move or swap of one stop that improves the plan most, by more than `below`. The nearest days
 * come first, and a day is only tried while the least it can cost would still beat what was found.
 */
function bestChange(board: Board, from: number, stop: Activity, below: number): Change | undefined {
  const { days, costs, middles, rules, trials, editable } = board;
  const { costOf } = trials;
  const home = days[from];
  if (!home) return undefined;
  let best: Change | undefined;
  let bar = below;
  const consider = (changed: Change['days'], penalty: number) => {
    if (trials.exhausted()) return;
    const delta = changed.reduce((sum, [i, day]) => sum + costOf(day) - (costs[i] ?? 0), 0) + penalty;
    if (delta >= bar) return;
    bar = delta;
    best = { stop, days: changed, delta };
  };
  /** What a better order could save on a day that keeps its number of stops. */
  const issues = (at: number) => (costs[at] ?? 0) - crowding(visits(days[at] as DayPlan), rules);

  const rest = without(home, stop.id);
  const here = home.activities.findIndex((a) => a.id === stop.id);
  for (let at = 0; at <= rest.activities.length && 1 - issues(from) < bar; at++) {
    if (at !== here) consider([[from, insert(rest, stop, at)]], 1);
  }

  const others = days
    .map((day, to) => ({ day, to, penalty: detour(stop, middles[to]) }))
    .filter(({ day, to, penalty }) => to !== from && editable(day) && Number.isFinite(penalty))
    .sort((a, b) => a.penalty - b.penalty || a.to - b.to);
  const hours = rules.hours(stop);
  for (const { day: other, to, penalty } of others) {
    const shut = hours && closedAllDay(hours, other.date) ? ISSUE_WEIGHTS.closed : 0;
    // a meal only trades places with the same meal, so no day ends up with two lunches
    for (const [at, candidate] of other.activities.entries()) {
      if (penalty + shut - issues(from) - issues(to) >= bar) break;
      if (!movable(rules, candidate)) continue;
      if (rules.slots.get(candidate.id) !== rules.slots.get(stop.id)) continue;
      consider(
        [
          [from, replaceAt(home, here, candidate)],
          [to, replaceAt(other, at, stop)],
        ],
        penalty + detour(candidate, middles[from]),
      );
    }
    if (isMeal(rules, stop)) continue;
    const least = penalty + shut + crowding(visits(other) + 1, rules) - (costs[to] ?? 0);
    for (let at = 0; at <= other.activities.length; at++) {
      if (least - (costs[from] ?? 0) >= bar || least + costOf(rest) - (costs[from] ?? 0) >= bar) break;
      consider(
        [
          [from, rest],
          [to, insert(other, stop, at)],
        ],
        penalty,
      );
    }
  }
  return best;
}

/**
 * Which stop an overfull day loses first: the one without which it works best, and of several the
 * least certain, sights before meals, the latest.
 */
function dropCandidate(day: DayPlan, rules: Rules, costOf: Trials['costOf']): Activity | undefined {
  const rank = (a: Activity, i: number) =>
    (a.verification === 'verified' ? 0 : 1000) +
    (isMeal(rules, a) ? 0 : 500) +
    (a.bookingRequired ? 0 : 100) +
    i;
  return day.activities
    .map((activity, i) => ({ activity, score: rank(activity, i) }))
    .filter(({ activity: a }) => movable(rules, a) && !a.isMandatory && !rules.keep.has(a.id))
    .map((candidate) => ({ ...candidate, left: costOf(without(day, candidate.activity.id)) }))
    .sort((a, b) => a.left - b.left || b.score - a.score)[0]?.activity;
}

const SHORTEST_VISIT = 45;

const isLate = (issue: Issue) => issue.kind === 'late' || issue.kind === 'overlap';

/**
 * A quarter of an hour less for every visit that keeps a stop from being on time: itself and the
 * ones before it, back to the last one with a fixed time. `null` when none can be any shorter.
 */
function shorterVisits(day: DayPlan, rules: Rules): DayPlan | null {
  const late = new Set(
    issuesOf(day, rules)
      .filter(isLate)
      .map((i) => i.id),
  );
  const holding = new Set<string>();
  let run: Activity[] = [];
  for (const activity of day.activities) {
    run = isFixedActivity(activity) || rules.frozen.has(activity.id) ? [] : [...run, activity];
    if (late.has(activity.id)) for (const { id } of run) holding.add(id);
  }

  let changed = false;
  const activities = day.activities.map((a) => {
    if (!holding.has(a.id) || STRUCTURAL.has(a.type) || a.type === 'food') return a;
    if (a.durationMinutes <= SHORTEST_VISIT) return a;
    changed = true;
    return { ...a, durationMinutes: Math.max(SHORTEST_VISIT, a.durationMinutes - 15) };
  });
  return changed ? { ...day, activities } : null;
}

export interface RepairResult {
  days: DayPlan[];
  /** Notable decisions, for the change summary, by the stop or day they are about. */
  notes: Map<string, string>;
}

export interface RepairOptions {
  /** Days that may change; others are left as they are. Default all. */
  only?: ReadonlySet<number>;
}

/** Stops the search moved, with the weekday whose opening hours were the reason, if they were. */
type Moved = Map<string, string | undefined>;

export function repairDays(
  input: DayPlan[],
  rules: Rules,
  legs: LegBook,
  { only }: RepairOptions = {},
): RepairResult {
  const notes: RepairResult['notes'] = new Map();
  const editable = (day: DayPlan) => !only || only.has(day.dayNumber);
  const trials = createTrials(rules, legs);

  const problemStops = (day: DayPlan): Activity[] => {
    const flagged = new Set(issuesOf(day, rules).map((i) => i.id));
    const crowded = overload(day, rules) > 0;
    return day.activities.filter(
      (a) => movable(rules, a) && (flagged.has(a.id) || (crowded && !isMeal(rules, a))),
    );
  };

  /** Moves and swaps the stops of these days for as long as that makes them work better. */
  const rearrange = (start: DayPlan[], among: Board['editable'], moved: Moved): DayPlan[] => {
    let days = start;
    /** Days that no single change improves, until another day changes. */
    const stuck = new Set<number>();
    while (!trials.exhausted()) {
      const costs = days.map((day) => dayCost(day, rules));
      // the worst day first, so that a search cut short has mended what mattered most
      const from = costs.reduce(
        (worst, cost, i) =>
          among(days[i] as DayPlan) && !stuck.has(i) && cost > (costs[worst] ?? 0) ? i : worst,
        -1,
      );
      const before = days[from];
      if (!before) break;
      const board: Board = { days, costs, middles: days.map(middleOf), rules, trials, editable: among };
      let best: Change | undefined;
      for (const stop of problemStops(before)) {
        best = bestChange(board, from, stop, best?.delta ?? 0) ?? best;
      }
      if (!best) {
        stuck.add(from);
        continue;
      }
      stuck.clear();
      const { id } = best.stop;
      const shut = issuesOf(before, rules).some(
        (i) => i.id === id && (i.kind === 'closed' || i.kind === 'partial'),
      );
      moved.set(id, moved.get(id) ?? (shut ? weekdayName(before.date) : undefined));
      for (const [i, day] of best.days) {
        days = days.map((d, j) => (j === i ? settle(day, rules, legs) : d));
      }
    }
    return days;
  };

  const lateBy = (day: DayPlan) =>
    issuesOf(day, rules).reduce((sum, i) => sum + (isLate(i) ? i.minutes : 0), 0);

  /**
   * What was meant for the evening may come earlier when the evening has no room for it, or for the
   * dinner after it: a view by day is better than none.
   */
  const easeEvening = (day: DayPlan): DayPlan => {
    const held = new Map(
      day.activities.flatMap(({ id }) => {
        const hold = rules.slots.get(id) === 'evening' ? rules.holds.get(id) : undefined;
        return hold === undefined ? [] : [[id, hold] as const];
      }),
    );
    if (held.size === 0 || dayCost(day, rules) === 0) return day;
    for (const id of held.keys()) {
      rules.slots.set(id, 'any');
      rules.holds.delete(id);
    }
    const activities = day.activities.map((a) => (held.has(a.id) ? byDay(a) : a));
    const [freed] = rearrange([settle({ ...day, activities }, rules, legs)], () => true, new Map());
    if (freed && dayCost(freed, rules) < dayCost(day, rules)) return freed;
    for (const [id, hold] of held) {
      rules.slots.set(id, 'evening');
      rules.holds.set(id, hold);
    }
    return day;
  };

  /**
   * An overfull day loses stops, and if what is left may not be dropped, visits get shorter. Only as
   * far as it helps: a day that is as late without a stop as with it keeps the stop.
   */
  const fit = (full: DayPlan): DayPlan => {
    const day = easeEvening(full);
    let kept = day;
    const attempt = (next: DayPlan, said: RepairResult['notes']) => {
      const gain = dayCost(kept, rules) - dayCost(next, rules) || lateBy(kept) - lateBy(next);
      if (gain <= 0) return;
      kept = next;
      for (const [about, note] of said) notes.set(about, note);
    };

    const lost: RepairResult['notes'] = new Map();
    for (let current = day; lateBy(current) > 0 || overload(current, rules) > 0;) {
      const victim = dropCandidate(current, rules, trials.costOf);
      if (!victim) break;
      lost.set(
        victim.id,
        `Left out ${victim.title}: day ${day.dayNumber} (${weekdayName(day.date)}) has no room for it.`,
      );
      const rest = settle(without(current, victim.id), rules, legs);
      current = rearrange([rest], () => true, new Map())[0] ?? rest;
      attempt(current, lost);
    }

    const shorter = new Map([
      [`shorter ${day.dayNumber}`, `Shortened visits on day ${day.dayNumber} to fit them in.`],
    ]);
    for (let current = kept; lateBy(current) > 0;) {
      const next = shorterVisits(current, rules);
      if (!next) break;
      current = settle(next, rules, legs);
      attempt(current, shorter);
    }
    if (lateBy(kept) > 0) {
      notes.set(
        `full ${day.dayNumber}`,
        `Day ${day.dayNumber} holds more than fits into it: another day would help.`,
      );
    }
    return kept;
  };

  let days = input.map((day) => (editable(day) ? settle(day, rules, legs) : day));
  const moved: Moved = new Map();
  // what one day lost may make room for a stop that does not work on another
  for (let before: DayPlan[] = []; days.some((day, i) => day !== before[i]);) {
    before = days;
    days = rearrange(days, editable, moved).map((day) => (editable(day) ? fit(day) : day));
  }

  const homes = new Map(input.flatMap((day) => day.activities.map((a) => [a.id, day.dayNumber] as const)));
  for (const { date, dayNumber, activities } of days) {
    for (const { id, title } of activities) {
      const weekday = moved.get(id);
      if (moved.has(id) && homes.get(id) !== dayNumber) {
        const why = weekday ? `because of its opening hours on ${weekday}` : 'so that both days work';
        notes.set(id, `Moved ${title} to ${weekdayName(date)} (day ${dayNumber}) ${why}.`);
      } else if (weekday) {
        notes.set(id, `Rearranged day ${dayNumber} around the opening hours of ${title}.`);
      }
    }
  }
  return { days, notes };
}
