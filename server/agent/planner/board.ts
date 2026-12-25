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
import { dayIssues, issueCost, scheduleDay, type HoursLookup, type Issue, type Slot } from './schedule.ts';
import { withEstimatedLegs, withRoutedLegs, type TravelContext } from './travel.ts';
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
  { limits, left, signal }: Omit<LookupOptions, 'languageCode'>,
): LegBook {
  const clock = busyClock(() => limits.routeStageMs);
  const ms = () => Math.min(clock.left(limits.routingMs), left());
  const routed = new Map<string, TravelLeg>();
  const preferred = new Map<string, TravelLeg['preferredMode']>();
  let estimated = 0;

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
    const estimates = withEstimatedLegs(day.activities, travel);
    const activities = estimates.map((activity, i) => {
      const key = pair(activity, day.activities[i + 1]);
      const leg = choose(key, routed.get(key) ?? activity.leg);
      return leg ? { ...activity, leg } : activity;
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
  return legs.apply(scheduleDay(legs.apply(day), timing(rules, day)));
}

export function issuesOf(day: DayPlan, rules: Rules): Issue[] {
  return dayIssues(day, { ...timing(rules, day), slot: (a) => rules.slots.get(a.id) ?? 'any' });
}

const overload = (day: DayPlan, rules: Rules) =>
  Math.max(0, day.activities.filter((a) => !STRUCTURAL.has(a.type)).length - rules.maxStops);

const dayCost = (day: DayPlan, rules: Rules) => issueCost(issuesOf(day, rules)) + 60 * overload(day, rules);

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
  days: [index: number, day: DayPlan][];
  /** Lower is better; negative improves the plan. */
  delta: number;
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
function detour(activity: Activity, day: DayPlan): number {
  const middle = centroid(day.activities.flatMap((a) => (a.coordinates ? [a.coordinates] : [])));
  if (!activity.coordinates || !middle) return 5;
  const km = haversineMeters(activity.coordinates, middle) / 1000;
  return km > 40 ? Number.POSITIVE_INFINITY : 2 + Math.min(20, km);
}

function bestChange(
  days: DayPlan[],
  rules: Rules,
  legs: LegBook,
  from: number,
  stop: Activity,
  editable: (day: DayPlan) => boolean,
): Change | null {
  let best: Change | null = null;
  const costs = days.map((d) => dayCost(d, rules));
  const consider = (changed: [number, DayPlan][], penalty: number) => {
    const settled = changed.map(([i, day]): [number, DayPlan] => [i, settle(day, rules, legs)]);
    const delta = settled.reduce((sum, [i, day]) => sum + dayCost(day, rules) - (costs[i] ?? 0), 0) + penalty;
    if (delta < 0 && (!best || delta < best.delta)) best = { days: settled, delta };
  };

  const home = days[from];
  if (!home) return null;
  const rest = without(home, stop.id);
  const here = home.activities.findIndex((a) => a.id === stop.id);

  for (let at = 0; at <= rest.activities.length; at++) {
    if (at !== here) consider([[from, insert(rest, stop, at)]], 1);
  }

  days.forEach((other, to) => {
    if (to === from || !editable(other)) return;
    const penalty = detour(stop, other);
    if (!Number.isFinite(penalty)) return;
    // a meal only trades places with the same meal, so no day ends up with two lunches
    other.activities.forEach((candidate, at) => {
      if (!movable(rules, candidate)) return;
      if (rules.slots.get(candidate.id) !== rules.slots.get(stop.id)) return;
      consider(
        [
          [from, replaceAt(home, here, candidate)],
          [to, replaceAt(other, at, stop)],
        ],
        penalty + detour(candidate, home),
      );
    });
    if (isMeal(rules, stop)) return;
    for (let at = 0; at <= other.activities.length; at++) {
      consider(
        [
          [from, rest],
          [to, insert(other, stop, at)],
        ],
        penalty,
      );
    }
  });
  return best;
}

/** Which stop an overfull day loses first: unconfirmed ones, then sights, latest first. */
function dropCandidate(day: DayPlan, rules: Rules): Activity | undefined {
  const rank = (a: Activity, i: number) =>
    (a.verification === 'verified' ? 0 : 1000) +
    (isMeal(rules, a) ? 0 : 500) +
    (a.bookingRequired ? 0 : 100) +
    i;
  return day.activities
    .map((activity, i) => ({ activity, score: rank(activity, i) }))
    .filter(({ activity: a }) => movable(rules, a) && !a.isMandatory && !rules.keep.has(a.id))
    .sort((a, b) => b.score - a.score)[0]?.activity;
}

const SHORTEST_VISIT = 45;

/** Every visit that may change, a quarter of an hour shorter; `null` when none can. */
function shorterVisits(day: DayPlan, rules: Rules): DayPlan | null {
  let changed = false;
  const activities = day.activities.map((a) => {
    if (!movable(rules, a) || a.type === 'food' || a.durationMinutes <= SHORTEST_VISIT) return a;
    changed = true;
    return { ...a, durationMinutes: Math.max(SHORTEST_VISIT, a.durationMinutes - 15) };
  });
  return changed ? { ...day, activities } : null;
}

export interface RepairResult {
  days: DayPlan[];
  /** Notable decisions, for the change summary. */
  notes: string[];
}

export interface RepairOptions {
  /** Days that may change; others are left as they are. Default all. */
  only?: ReadonlySet<number>;
}

export function repairDays(
  input: DayPlan[],
  rules: Rules,
  legs: LegBook,
  { only }: RepairOptions = {},
): RepairResult {
  let days = input.map((day) => (only && !only.has(day.dayNumber) ? day : settle(day, rules, legs)));
  const notes: string[] = [];
  const editable = (day: DayPlan) => !only || only.has(day.dayNumber);

  const problemStops = (day: DayPlan): Activity[] => {
    const flagged = new Set(issuesOf(day, rules).map((i) => i.id));
    const crowded = overload(day, rules) > 0;
    return day.activities.filter(
      (a) => movable(rules, a) && (flagged.has(a.id) || (crowded && !isMeal(rules, a))),
    );
  };

  for (let round = 0; round < 24; round++) {
    let best: { change: Change; stop: Activity; from: number } | null = null;
    days.forEach((day, from) => {
      if (!editable(day)) return;
      for (const stop of problemStops(day)) {
        const change = bestChange(days, rules, legs, from, stop, editable);
        if (change && (!best || change.delta < best.change.delta)) best = { change, stop, from };
      }
    });
    if (!best) break;
    const { change, stop, from } = best as { change: Change; stop: Activity; from: number };
    const before = days[from] as DayPlan;
    const reason = issuesOf(before, rules).find((i) => i.id === stop.id)?.kind;
    for (const [i, day] of change.days) days = days.map((d, j) => (j === i ? day : d));
    const now = days.find((d) => d.activities.some((a) => a.id === stop.id));
    if (now && now.dayNumber !== before.dayNumber) {
      const why =
        reason === 'closed' || reason === 'partial'
          ? ` because of its opening hours on ${weekdayName(before.date)}`
          : ' so that both days work';
      notes.push(`Moved ${stop.title} to ${weekdayName(now.date)} (day ${now.dayNumber})${why}.`);
    } else if (reason === 'closed' || reason === 'partial') {
      notes.push(`Rearranged day ${before.dayNumber} around the opening hours of ${stop.title}.`);
    }
  }

  const isLate = (day: DayPlan) =>
    issuesOf(day, rules).some((i) => i.kind === 'late' || i.kind === 'overlap');

  days = days.map((day) => {
    if (!editable(day)) return day;
    let current = day;
    for (;;) {
      if (!isLate(current) && overload(current, rules) === 0) return current;
      const victim = dropCandidate(current, rules);
      if (!victim) break;
      notes.push(
        `Left out ${victim.title}: day ${current.dayNumber} (${weekdayName(current.date)}) has no room for it.`,
      );
      current = settle(without(current, victim.id), rules, legs);
    }
    // what is left may not be dropped, so visits get shorter before the timetable breaks
    let shortened = false;
    while (isLate(current)) {
      const shorter = shorterVisits(current, rules);
      if (!shorter) break;
      current = settle(shorter, rules, legs);
      shortened = true;
    }
    if (shortened) notes.push(`Shortened visits on day ${current.dayNumber} to fit them in.`);
    if (isLate(current)) {
      notes.push(`Day ${current.dayNumber} holds more than fits into it: another day would help.`);
    }
    return current;
  });

  return { days, notes: [...new Set(notes)] };
}
