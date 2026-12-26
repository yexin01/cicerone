/**
 * Whether a day has a better order, and what taking it would do. The order comes from the engine's
 * `optimizeDayOrder`; a dry run of it then shows the new times and anything it would break.
 */

import { estimateLegOptions } from '../../../../shared/engine/geo.ts';
import { applyOps } from '../../../../shared/engine/ops.ts';
import { isOrderAnchor, optimizeDayOrder } from '../../../../shared/engine/optimize.ts';
import { timelineStarts } from '../../../../shared/engine/schedule.ts';
import { tryParseTime } from '../../../../shared/engine/time.ts';
import { getSelectedOption } from '../../../../shared/engine/transport.ts';
import { validateItinerary } from '../../../../shared/engine/validate.ts';
import type { ItineraryOp } from '../../../../shared/ops.ts';
import type { DayPlan, Itinerary, TravelMode, TravelPreferences } from '../../../../shared/schemas.ts';
import { hopKey, needsLeg } from '../../../lib/trip/itinerary.ts';
import { applyLegFacts, type LegFact } from '../../../lib/trip/viewData.ts';
import { staysPut, withEstimatedLegs } from '../../../lib/trip/safeChange.ts';
import type { LocalMoment } from '../../../lib/trip/selectors.ts';

/** On the day itself, what has begun keeps its place: nobody goes back to visit it later. */
export function holdStarted(day: DayPlan, now: LocalMoment): DayPlan {
  const minute = tryParseTime(now.time);
  if (day.date !== now.date || minute === null) return day;
  const starts = timelineStarts(day.activities);
  const activities = day.activities.map((a, i) =>
    (starts[i] ?? Infinity) <= minute ? { ...a, isLocked: true } : a,
  );
  return { ...day, activities };
}

/** Two stops next to each other that may trade places: without them there is nothing to reorder. */
export function canReorder(day: DayPlan): boolean {
  return day.activities.some((a, i) => {
    const next = day.activities[i + 1];
    return next !== undefined && !isOrderAnchor(a) && !isOrderAnchor(next);
  });
}

/** The way the day is mostly traveled, which is what the times should be measured in. */
export function dayMode(day: DayPlan): TravelMode {
  const counts = new Map<TravelMode, number>();
  for (const activity of day.activities) {
    const chosen = getSelectedOption(activity.leg)?.mode;
    if (!chosen) continue;
    const mode = chosen === 'taxi' ? 'drive' : chosen === 'other' ? 'walk' : chosen;
    counts.set(mode, (counts.get(mode) ?? 0) + 1);
  }
  let best: TravelMode = 'walk';
  for (const [mode, count] of counts) if (count > (counts.get(best) ?? 0)) best = mode;
  return best;
}

/** Positions in `day.activities` of the stops a router can place. */
export const locatedIndexes = (day: DayPlan): number[] =>
  day.activities.flatMap((a, i) => (a.coordinates ? [i] : [])).slice(0, 25);

/** Spreads a matrix between the located stops back over all stops of the day. */
export function matrixForDay(
  day: DayPlan,
  indexes: readonly number[],
  durations: ReadonlyArray<ReadonlyArray<number | null>>,
): (number | null)[][] {
  const full = day.activities.map(() => day.activities.map((): number | null => null));
  indexes.forEach((from, i) => {
    indexes.forEach((to, j) => {
      const value = durations[i]?.[j];
      if (typeof value === 'number') full[from]![to] = value;
    });
  });
  return full;
}

export interface OrderRow {
  id: string;
  title: string;
  time: string;
  /** Keeps its position whatever the order of the others. */
  fixed: boolean;
}

export interface Evaluation {
  /** `unsafe`: it would move a locked stop or booked travel, so it is not offered. */
  kind: 'better' | 'same' | 'unsafe';
  op: ItineraryOp;
  savedMinutes: number;
  travelMinutes: number;
  before: OrderRow[];
  after: OrderRow[];
  /** Problems the new order would cause that the day does not have now. */
  problems: string[];
}

const rows = (day: DayPlan): OrderRow[] =>
  day.activities.map((a) => ({ id: a.id, title: a.title, time: a.time, fixed: isOrderAnchor(a) }));

function problemsOf(trip: Itinerary, preferences: TravelPreferences) {
  const result = validateItinerary(withEstimatedLegs(trip, preferences), { preferences });
  return Object.entries(result.byActivity).flatMap(([id, warnings]) =>
    warnings
      .filter((w) => w.severity !== 'info')
      .map((w) => ({ key: `${id}|${w.code}|${w.severity}`, message: w.message })),
  );
}

/**
 * A new order has journeys nobody has computed. The day is timed again once they are known, so the
 * preview does the same with straight-line estimates, the way the app applies routed ones.
 */
function withNewJourneys(trip: Itinerary, dayNumber: number, preferences: TravelPreferences): Itinerary {
  const facts = new Map<string, LegFact>();
  const day = trip.days.find((d) => d.dayNumber === dayNumber);
  day?.activities.forEach((from, i) => {
    const to = day.activities[i + 1];
    if (!to?.coordinates || !from.coordinates || !needsLeg(from)) return;
    const key = hopKey(trip, from, to);
    if (key)
      facts.set(key, { options: estimateLegOptions(from.coordinates, to.coordinates), computedAt: '' });
  });
  return applyLegFacts(trip, facts, { preferences, editedDays: [dayNumber] });
}

export function evaluateOrder(
  trip: Itinerary,
  day: DayPlan,
  preferences: TravelPreferences,
  matrixMinutes?: (number | null)[][],
): Evaluation {
  const found = optimizeDayOrder(day, matrixMinutes ? { matrixMinutes } : {});
  const op: ItineraryOp = { op: 'reorder_day', dayNumber: day.dayNumber, activityIds: found.activityIds };
  const same: Evaluation = {
    kind: 'same',
    op,
    savedMinutes: 0,
    travelMinutes: found.beforeMinutes,
    before: rows(day),
    after: rows(day),
    problems: [],
  };
  if (!found.changed) return same;

  const result = applyOps(trip, [op], { preferences });
  const timed = withNewJourneys(result.itinerary, day.dayNumber, preferences);
  const next = timed.days.find((d) => d.dayNumber === day.dayNumber);
  if (result.errors.length > 0 || !next) return same;

  const movesPinned = day.activities.some(
    (a) => (staysPut(a) || a.isLocked) && next.activities.find((n) => n.id === a.id)?.time !== a.time,
  );
  const known = new Set(problemsOf(trip, preferences).map((p) => p.key));
  const problems = problemsOf(timed, preferences)
    .filter((p) => !known.has(p.key))
    .map((p) => p.message);

  return {
    ...same,
    kind: movesPinned ? 'unsafe' : 'better',
    savedMinutes: Math.max(1, Math.round(found.beforeMinutes - found.afterMinutes)),
    travelMinutes: found.afterMinutes,
    after: rows(next),
    problems: [...new Set(problems)],
  };
}
