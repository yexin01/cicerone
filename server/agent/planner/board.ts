/**
 * The days being planned: how each is timed and ordered, and the deterministic repairs that run
 * before any model is asked (move a stop to when it is open, swap, drop what does not fit).
 */
import {
  centroid,
  haversineMeters,
  isFixedActivity,
  lostToClosing,
  openIntervalsForDate,
  optimizeDayOrder,
  timelineStarts,
} from '../../../shared/engine/index.ts';
import type { Activity, ActivityType, DayPlan, LatLng, TravelLeg } from '../../../shared/schemas.ts';
import type { AppDeps } from '../../types.ts';
import { busyClock, type LookupOptions } from './async.ts';
import type { DayWindow } from './context.ts';
import {
  byDay,
  closedAllDay,
  dayIssues,
  easedHold,
  ISSUE_WEIGHTS,
  issueCost,
  scheduleDay,
  type HoursLookup,
  type Issue,
  type Slot,
} from './schedule.ts';
import { estimatedLeg, withLeg, withRoutedLegs, type TravelContext } from './travel.ts';
import { weekdayName } from './prompts.ts';
import { nameKey } from './text.ts';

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
  /** For a plan that is being changed: every stop stays where it is held, whatever is wrong with it. */
  strict?: boolean;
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

function holdsOn(day: DayPlan, rules: Rules, window: DayWindow): ReadonlyMap<string, number> {
  if (rules.strict) return rules.holds;
  const holds = new Map<string, number>();
  for (const stop of day.activities) {
    const hold = rules.holds.get(stop.id);
    if (hold === undefined) continue;
    const about = { date: day.date, window, hours: rules.hours(stop) };
    const slot = rules.slots.get(stop.id) ?? 'any';
    holds.set(stop.id, easedHold(hold, slot, stop, about));
  }
  return holds;
}

const timing = (rules: Rules, day: DayPlan) => {
  const window = rules.windowFor(day);
  return {
    window,
    hours: rules.hours,
    holds: holdsOn(day, rules, window),
    buffer: rules.buffer,
    fixedIds: [...rules.frozen],
  };
};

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

/** On the scale of `ISSUE_WEIGHTS`: a little less than what is known to go wrong. */
const DOUBT = 12;

/**
 * For every stop, how much it matters that it comes when such sights have usually closed, where nobody
 * knows its hours: twice as much for what the trip is for.
 */
function doubtsOf(day: DayPlan, rules: Rules): number[] {
  const starts = timelineStarts(day.activities);
  return day.activities.map((stop, i) => {
    if (rules.hours(stop) || !movable(rules, stop)) return 0;
    const isMain = stop.bookingRequired || !droppable(rules, stop);
    return DOUBT * (isMain ? 2 : 1) * lostToClosing(stop, starts[i] ?? 0);
  });
}

const doubtOf = (day: DayPlan, rules: Rules) => doubtsOf(day, rules).reduce((sum, n) => sum + n, 0);

const costWithDoubt = (day: DayPlan, rules: Rules) => dayCost(day, rules) + doubtOf(day, rules);

/** The order that travels least, unless it breaks opening hours, likely ones too, or the day window. */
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
  return costWithDoubt(reordered, rules) <= costWithDoubt(asProposed, rules) ? reordered : asProposed;
}

/* Repair ----------------------------------------------------------------------------------------- */

interface Change {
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
}

/**
 * Stops a repair may time while it looks for better orders: a second or two of work, during which
 * this server answers nobody else. Only long trips with most days overfull come near it.
 */
const MAX_TIMED_STOPS = 50_000;
/** Kept back from that for what comes last: bringing back what was left out. */
const TIMED_STOPS_AT_LAST = 12_500;

/** What is to get better. */
interface Goal {
  trials: Trials;
  /** How much there is to gain on a day. */
  trouble: (day: DayPlan) => number;
  /** The stops that might be better off elsewhere. */
  stops: (day: DayPlan) => Activity[];
}

interface Trials {
  /** What a day costs as it is timed. */
  rate: (day: DayPlan) => number;
  /** What a day would cost once it is timed. */
  costOf: (day: DayPlan) => number;
  exhausted: () => boolean;
}

/** Remembers every order it was asked about: from one round to the next only a day or two changes. */
function createTrials(rules: Rules, legs: LegBook, judge: typeof dayCost, most: number): Trials {
  const rate = (day: DayPlan) => judge(day, rules);
  const known = new Map<string, number>();
  let timed = 0;
  const costOf = (day: DayPlan): number => {
    const stops = day.activities.map(
      (a) => `${a.id}@${a.time}+${a.durationMinutes}~${rules.holds.get(a.id) ?? ''}`,
    );
    const key = `${day.dayNumber}|${stops.join('|')}`;
    let cost = known.get(key);
    if (cost === undefined) {
      cost = rate(settle(day, rules, legs));
      known.set(key, cost);
      timed += day.activities.length;
    }
    return cost;
  };
  return { rate, costOf, exhausted: () => timed >= most };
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

/** The day with one more stop, at every place in its order. */
const withStop = (day: DayPlan, stop: Activity): DayPlan[] =>
  Array.from({ length: day.activities.length + 1 }, (_, at) => insert(day, stop, at));

/**
 * Going to another day costs a little more the further that day's stops are; another city is out,
 * also for a stop that is nowhere on the map.
 */
function detour(stop: Activity, from: DayPlan, to: DayPlan, middle = middleOf(to)): number {
  if (!stop.coordinates || !middle) {
    return nameKey(from.city ?? '') === nameKey(to.city ?? '') ? 5 : Number.POSITIVE_INFINITY;
  }
  const km = haversineMeters(stop.coordinates, middle) / 1000;
  return km > 40 ? Number.POSITIVE_INFINITY : 2 + Math.min(20, km);
}

/** How far it is from the first stop to the last, as the crow flies. */
const walkOf = ({ activities }: DayPlan) => {
  const points = activities.flatMap((a) => (a.coordinates ? [a.coordinates] : []));
  return points.reduce((sum, p, i) => sum + (i > 0 ? haversineMeters(points[i - 1] as LatLng, p) : 0), 0);
};

const middleOf = (day: DayPlan) =>
  centroid(day.activities.flatMap((a) => (a.coordinates ? [a.coordinates] : [])));

/**
 * The move or swap of one stop that improves the plan most, by more than `below`. The nearest days
 * come first, and a day is only tried while the least it can cost would still beat what was found.
 */
function bestChange(board: Board, from: number, stop: Activity, below: number): Change | undefined {
  const { days, costs, middles, rules, trials } = board;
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
    best = { days: changed, delta };
  };
  /** What a better order could save on a day that keeps its number of stops. */
  const issues = (at: number) => (costs[at] ?? 0) - crowding(visits(days[at] as DayPlan), rules);

  const rest = without(home, stop.id);
  const here = home.activities.findIndex((a) => a.id === stop.id);
  for (let at = 0; at <= rest.activities.length && 1 - issues(from) < bar; at++) {
    if (at !== here) consider([[from, insert(rest, stop, at)]], 1);
  }

  const others = days
    .map((day, to) => ({ day, to, penalty: detour(stop, home, day, middles[to]) }))
    .filter(({ to, penalty }) => to !== from && Number.isFinite(penalty))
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
        penalty + detour(candidate, other, home, middles[from]),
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

/** One more thing to see, of many. */
const LEAST_LOSS = 30;

/**
 * What the traveler loses with a stop, on the scale of `ISSUE_WEIGHTS`: what has to be booked ahead is
 * what the trip is for, and a day keeps its meals.
 */
const lossOf = (rules: Rules, stop: Activity) =>
  stop.bookingRequired ? ISSUE_WEIGHTS.closed : isMeal(rules, stop) ? 2 * LEAST_LOSS : LEAST_LOSS;

const droppable = (rules: Rules, stop: Activity) =>
  movable(rules, stop) && !stop.isMandatory && !rules.keep.has(stop.id);

/**
 * Which stop an overfull day loses first, and what that costs: the one without which the traveler is
 * best off, and of several the least certain, sights before meals, the latest. Nothing is lost with
 * a sight that is closed.
 */
function dropCandidate(
  day: DayPlan,
  rules: Rules,
  costOf: Trials['costOf'],
): { victim: Activity; cost: number } | undefined {
  const shut = new Set(
    issuesOf(day, rules)
      .filter((i) => i.kind === 'closed')
      .map((i) => i.id),
  );
  const rank = (a: Activity, i: number) =>
    (a.verification === 'verified' ? 0 : 1000) + (isMeal(rules, a) ? 0 : 500) + i;
  return day.activities
    .map((victim, i) => ({ victim, score: rank(victim, i) }))
    .filter(({ victim }) => droppable(rules, victim))
    .map(({ victim, score }) => {
      const useless = shut.has(victim.id) && !isMeal(rules, victim);
      const cost = costOf(without(day, victim.id)) + (useless ? 0 : lossOf(rules, victim));
      return { victim, score, cost };
    })
    .sort((a, b) => a.cost - b.cost || b.score - a.score)[0];
}

const SHORTEST_VISIT = 45;

const isLate = (issue: Issue) => issue.kind === 'late' || issue.kind === 'overlap';

/** How many minutes too long the day is. */
const lateBy = (day: DayPlan, rules: Rules) =>
  issuesOf(day, rules).reduce((sum, i) => sum + (isLate(i) ? i.minutes : 0), 0);

/**
 * A quarter of an hour less for every visit that keeps a stop from being on time: itself and the
 * ones before it, back to the last one with a fixed time. `null` when none can be any shorter.
 */
function shorterVisits(day: DayPlan, rules: Rules, shortest: (visit: Activity) => number): DayPlan | null {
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
    const durationMinutes = Math.max(shortest(a), a.durationMinutes - 15);
    if (durationMinutes >= a.durationMinutes) return a;
    changed = true;
    return { ...a, durationMinutes };
  });
  return changed ? { ...day, activities } : null;
}

/**
 * Moves and swaps stops until no single change makes the days work better, then takes from the
 * overfull ones what does not fit, and puts that wherever there is room for it. `drafted` is what an
 * earlier repair started from: how long visits were meant to be, and what was left out since.
 */
export function repairDays(
  input: DayPlan[],
  rules: Rules,
  legs: LegBook,
  drafted: readonly DayPlan[] = input,
): DayPlan[] {
  const trials = createTrials(rules, legs, dayCost, MAX_TIMED_STOPS);
  const problems: Goal = {
    trials,
    trouble: trials.rate,
    stops: (day) => {
      const flagged = new Set(issuesOf(day, rules).map((i) => i.id));
      const crowded = overload(day, rules) > 0;
      return day.activities.filter(
        (a) => movable(rules, a) && (flagged.has(a.id) || (crowded && !isMeal(rules, a))),
      );
    },
  };
  /** Sights that may have closed by the time the plan has them. */
  const doubts: Goal = {
    trials: createTrials(rules, legs, costWithDoubt, TIMED_STOPS_AT_LAST),
    trouble: (day) => doubtOf(day, rules),
    stops: (day) => {
      const each = doubtsOf(day, rules);
      return day.activities.filter((_, i) => (each[i] ?? 0) > 0);
    },
  };

  /**
   * The day put together anew around its meals and fixed stops: first the visits with the fewest
   * hours to choose from, each where it works best and then where it is nearest.
   */
  const rebuilt = (day: DayPlan, { costOf }: Trials): DayPlan => {
    const { start, end } = rules.windowFor(day);
    /** How many minutes there are in which the visit could begin. */
    const choice = (stop: Activity) => {
      const hours = rules.hours(stop);
      const open = hours ? openIntervalsForDate(hours, day.date) : [{ startMin: start, endMin: end }];
      return open.reduce((sum, { startMin, endMin }) => {
        const last = Math.min(endMin, end) - stop.durationMinutes;
        return sum + Math.max(0, last - Math.max(startMin, start));
      }, 0);
    };
    const loose = day.activities.filter(
      (a) => movable(rules, a) && (rules.slots.get(a.id) ?? 'any') === 'any',
    );
    const around = { ...day, activities: day.activities.filter((a) => !loose.includes(a)) };
    return [...loose]
      .sort((a, b) => choice(a) - choice(b))
      .reduce((sofar, stop) => {
        const [best] = withStop(sofar, stop)
          .map((order) => ({ order, cost: costOf(order), meters: walkOf(order) }))
          .sort((a, b) => a.cost - b.cost || a.meters - b.meters);
        return best ? best.order : sofar;
      }, around);
  };

  /** Moves and swaps the stops of these days for as long as that makes them work better. */
  const rearrange = (start: DayPlan[], { trials, trouble, stops } = problems): DayPlan[] => {
    let days = start;
    /** Days that no single change improves, until another day changes. */
    const stuck = new Set<number>();
    while (!trials.exhausted()) {
      const costs = days.map(trials.rate);
      const gains = days.map(trouble);
      // the worst day first, so that a search cut short has mended what mattered most
      const from = gains.reduce(
        (worst, gain, i) => (!stuck.has(i) && gain > (gains[worst] ?? 0) ? i : worst),
        -1,
      );
      const before = days[from];
      if (!before) break;
      const board: Board = { days, costs, middles: days.map(middleOf), rules, trials };
      let best: Change | undefined;
      for (const stop of stops(before)) {
        best = bestChange(board, from, stop, best?.delta ?? 0) ?? best;
      }
      if (!best) {
        const anew = rebuilt(before, trials);
        if (trials.exhausted() || trials.costOf(anew) >= (costs[from] ?? 0)) {
          stuck.add(from);
          continue;
        }
        best = { days: [[from, anew]], delta: 0 };
      }
      stuck.clear();
      for (const [i, day] of best.days) {
        days = days.map((d, j) => (j === i ? settle(day, rules, legs) : d));
      }
    }
    return days;
  };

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
    const [freed] = rearrange([settle({ ...day, activities }, rules, legs)]);
    if (freed && dayCost(freed, rules) < dayCost(day, rules)) return freed;
    for (const [id, hold] of held) {
      rules.slots.set(id, 'evening');
      rules.holds.set(id, hold);
    }
    return day;
  };

  /** The better of two versions of a day; the first when the second gains nothing. */
  const better = (kept: DayPlan, next: DayPlan): DayPlan =>
    (dayCost(kept, rules) - dayCost(next, rules) || lateBy(kept, rules) - lateBy(next, rules)) > 0
      ? next
      : kept;

  /** With visits as much shorter as it takes to be on time, or as far as that helps. */
  const trim = (day: DayPlan, shortest: (visit: Activity) => number): DayPlan => {
    let kept = day;
    for (let current = day; lateBy(current, rules) > 0;) {
      const next = shorterVisits(current, rules, shortest);
      if (!next) break;
      current = settle(next, rules, legs);
      kept = better(kept, current);
    }
    return kept;
  };

  const planned = new Map(
    drafted.flatMap((d) => d.activities.map((a) => [a.id, a.durationMinutes] as const)),
  );
  /** Three quarters of a visit are better than leaving another one out, and half when that is a main sight. */
  const brief = (instead?: Activity) => {
    const share = instead?.bookingRequired ? 0.5 : 0.75;
    return ({ id, durationMinutes }: Activity) =>
      Math.max(SHORTEST_VISIT, Math.ceil(((planned.get(id) ?? durationMinutes) * share) / 5) * 5);
  };

  /**
   * An overfull day gets shorter visits, then loses stops, and if what is left may not be dropped,
   * visits get as short as they can be. Only as far as it helps: a day that is as late without a
   * stop as with it keeps the stop.
   */
  const fit = (full: DayPlan): DayPlan => {
    let kept = easeEvening(full);
    for (let current = kept; lateBy(current, rules) > 0 || overload(current, rules) > 0;) {
      const drop = dropCandidate(current, rules, trials.costOf);
      const trimmed = trim(current, brief(drop?.victim));
      const fits = lateBy(trimmed, rules) === 0 && overload(trimmed, rules) === 0;
      if (fits && dayCost(trimmed, rules) < (drop?.cost ?? Infinity)) {
        kept = better(kept, trimmed);
        break;
      }
      if (!drop) break;
      const rest = settle(without(current, drop.victim.id), rules, legs);
      current = rearrange([rest])[0] ?? rest;
      kept = better(kept, current);
    }
    return trim(kept, () => SHORTEST_VISIT);
  };

  /** The day with this stop in it, in place of `out` if given, when that costs the others nothing. */
  const seated = (day: DayPlan, stop: Activity, out?: Activity): DayPlan | undefined => {
    const { trials } = doubts;
    const rest = out ? without(day, out.id) : day;
    if (trials.exhausted() || visits(rest) >= rules.maxStops) return undefined;
    const cost = trials.rate(day);
    const works = (next: DayPlan) => trials.costOf(next) <= cost;
    let order = withStop(rest, stop).find(works);
    if (!order && lossOf(rules, stop) > LEAST_LOSS) {
      order = [rebuilt(insert(rest, stop, 0), trials)].find(works);
    }
    return order && settle(order, rules, legs);
  };

  /**
   * What one day had no room for goes wherever there is some, the nearest day first. A main sight
   * may take the place of a lesser one, and so may a meal, on a day that has none like it.
   */
  const takeBack = (start: DayPlan[]): DayPlan[] => {
    let days = start;
    const there = new Set(days.flatMap((day) => day.activities.map((a) => a.id)));
    const left = drafted
      .flatMap((home) => home.activities.map((stop) => ({ stop, home })))
      .filter(({ stop }) => !there.has(stop.id))
      .sort((a, b) => lossOf(rules, b.stop) - lossOf(rules, a.stop));
    for (let next = left.shift(); next; next = left.shift()) {
      const { stop, home } = next;
      const slot = rules.slots.get(stop.id);
      const near = days
        .map((day) => ({ day, far: day.dayNumber === home.dayNumber ? 0 : detour(stop, home, day) }))
        .filter(({ day, far }) => {
          const taken = isMeal(rules, stop) && day.activities.some((a) => rules.slots.get(a.id) === slot);
          return Number.isFinite(far) && !taken;
        })
        .sort((a, b) => a.far - b.far || a.day.dayNumber - b.day.dayNumber)
        .map(({ day }) => day);
      const put = (day: DayPlan, seat: DayPlan) => {
        days = days.map((d) => (d === day ? seat : d));
      };
      const free = near.some((day) => {
        const seat = seated(day, stop);
        if (seat) put(day, seat);
        return seat !== undefined;
      });
      if (free || lossOf(rules, stop) <= LEAST_LOSS) continue;
      near.some((day) =>
        day.activities.some((out) => {
          const lesser = droppable(rules, out) && lossOf(rules, out) <= LEAST_LOSS;
          const seat = lesser ? seated(day, stop, out) : undefined;
          if (!seat) return false;
          put(day, seat);
          left.push({ stop: out, home: day });
          return true;
        }),
      );
    }
    return days;
  };

  /** A visit that would go on after closing time ends with it, when that leaves most of it. */
  const untilClosing = (day: DayPlan): DayPlan => {
    const lost = new Map(
      issuesOf(day, rules).flatMap((i) => (i.kind === 'partial' ? [[i.id, i.minutes] as const] : [])),
    );
    const activities = day.activities.map((a) => {
      const durationMinutes = a.durationMinutes - (lost.get(a.id) ?? 0);
      return movable(rules, a) && durationMinutes >= brief()(a) ? { ...a, durationMinutes } : a;
    });
    return lost.size > 0 ? better(day, settle({ ...day, activities }, rules, legs)) : day;
  };

  let days = input.map((day) => settle(day, rules, legs));
  // what one day lost may make room for a stop that does not work on another
  for (let before: DayPlan[] = []; days.some((day, i) => day !== before[i]);) {
    before = days;
    days = rearrange(days).map(fit);
  }
  // nothing that does not work waits for what is only likely
  return takeBack(rearrange(days, doubts)).map(untilClosing);
}

/**
 * Without the sights that are closed when the plan has them, once nothing better was found for them. What
 * the traveler asked for stays, with its warning, and so does a meal: the day needs one.
 */
export function withoutShut(
  days: DayPlan[],
  rules: Rules,
): { days: DayPlan[]; /** The ids of the sights left out. */ shut: ReadonlySet<string> } {
  const closed = days.flatMap((day) => issuesOf(day, rules)).filter((issue) => issue.kind === 'closed');
  const found = new Set(closed.map((issue) => issue.id));
  const useless = (a: Activity) => found.has(a.id) && droppable(rules, a) && !isMeal(rules, a);
  const shut = new Set(days.flatMap((day) => day.activities.filter(useless).map((a) => a.id)));
  const left = (day: DayPlan) => ({ ...day, activities: day.activities.filter((a) => !shut.has(a.id)) });
  return { days: shut.size > 0 ? days.map(left) : days, shut };
}

/**
 * What became of the days as they were drafted, by the stop or day it is about: what was left out or
 * moved, and why, and which days are still too full. Read off the result, so it is true of it; `shut` are
 * the sights that were left out because no time was found when they are open.
 */
export function repairNotes(
  drafted: readonly DayPlan[],
  days: readonly DayPlan[],
  rules: Rules,
  shut: ReadonlySet<string> = new Set(),
): Map<string, string> {
  const notes = new Map<string, string>();
  const homes = new Map(days.flatMap((day) => day.activities.map((a) => [a.id, { day, stop: a }] as const)));
  const places = new Set([...homes.values()].flatMap(({ stop }) => stop.place?.id ?? []));
  const shortened = new Set<number>();
  for (const { dayNumber, date, activities } of drafted) {
    const weekday = weekdayName(date);
    // with more must-sees than that on it, the day does not keep to the number
    const full = days.some((day) => day.dayNumber === dayNumber && visits(day) === rules.maxStops);
    for (const stop of activities) {
      const { id, title, durationMinutes } = stop;
      const now = homes.get(id);
      const hours = rules.hours(stop);
      const allDay = hours !== undefined && closedAllDay(hours, date);
      if (now) {
        const { dayNumber: to, date: when } = now.day;
        if (now.stop.durationMinutes < durationMinutes) shortened.add(to);
        if (to === dayNumber) continue;
        const why = allDay ? `because of its opening hours on ${weekday}` : 'so that both days work';
        notes.set(id, `Moved ${title} to ${weekdayName(when)} (day ${to}) ${why}.`);
      } else if (!stop.place || !places.has(stop.place.id)) {
        const at = `day ${dayNumber} (${weekday})`;
        const why = allDay
          ? `: it is closed on ${at}`
          : shut.has(id)
            ? `: it is not open when ${at} has time for it`
            : full
              ? ` to keep ${at} to ${rules.maxStops} stops`
              : `: ${at} has no room for it`;
        notes.set(id, `Left out ${title}${why}.`);
      }
    }
  }
  for (const day of days) {
    const { dayNumber } = day;
    if (shortened.has(dayNumber)) {
      notes.set(`shorter ${dayNumber}`, `Shortened visits on day ${dayNumber} to fit them in.`);
    }
    if (lateBy(day, rules) > 0) {
      const more = `Day ${dayNumber} holds more than fits into it: another day would help.`;
      notes.set(`full ${dayNumber}`, more);
    }
  }
  return notes;
}
