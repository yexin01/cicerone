/**
 * Planned against paid, per day and per kind of stop. Every figure comes out of the engine's own
 * `computeBudget`, run on the part in question, so the panel cannot disagree with the header.
 */

import { claimsAPlace, isPriceKnown } from '../../../lib/trip/selectors.ts';
import { computeBudget, type BudgetSummary } from '../../../../shared/engine/budget.ts';
import type { ActivityType, DayPlan, Itinerary } from '../../../../shared/schemas.ts';

export interface Amounts {
  /** The estimates, with fares. */
  planned: number;
  /** Recorded as paid. */
  paid: number;
  /** Paid where recorded, the estimate otherwise, with fares. */
  expected: number;
  /** Stops with a recorded amount. */
  recorded: number;
}

export interface DayAmounts extends Amounts {
  dayNumber: number;
  date: string;
  /** Costs more than an even share of the budget. */
  overShare: boolean;
}

export interface TypeAmounts extends Amounts {
  type: ActivityType;
}

export interface Breakdown {
  summary: BudgetSummary;
  days: DayAmounts[];
  /** Kinds with any money in them, the largest first. */
  types: TypeAmounts[];
  /** The budget spread evenly over the days; `null` without a budget. */
  dailyShare: number | null;
  /** Places to visit whose price nobody knows: the totals leave them out. */
  unpriced: number;
}

const withoutPaid = (days: DayPlan[]): DayPlan[] =>
  days.map((day) => ({
    ...day,
    activities: day.activities.map(({ actualCost: _actualCost, ...activity }) => activity),
  }));

const sum = (values: number[]) => Math.round(values.reduce((a, b) => a + b, 0) * 100) / 100;

export function breakdownOf(trip: Itinerary): Breakdown {
  const summary = computeBudget(trip);
  const dailyShare = summary.hasBudget && trip.days.length > 0 ? trip.totalBudget / trip.days.length : null;
  const stops = trip.days.flatMap((d) => d.activities);

  const days = trip.days.map((day): DayAmounts => {
    const only = computeBudget({ ...trip, days: [day] });
    return {
      dayNumber: day.dayNumber,
      date: day.date,
      planned: only.planned,
      paid: only.actual,
      expected: only.total,
      recorded: day.activities.filter((a) => a.actualCost !== undefined).length,
      overShare: dailyShare !== null && only.total > dailyShare + 0.005,
    };
  });

  const planned = computeBudget({ ...trip, days: withoutPaid(trip.days) }).byType;
  const types = (Object.keys(summary.byType) as ActivityType[])
    .map((type): TypeAmounts => {
      const paid = stops.filter((a) => a.type === type && a.actualCost !== undefined);
      return {
        type,
        planned: planned[type],
        paid: sum(paid.map((a) => a.actualCost ?? 0)),
        expected: summary.byType[type],
        recorded: paid.length,
      };
    })
    .filter((t) => t.planned > 0 || t.expected > 0 || t.recorded > 0)
    .sort((a, b) => b.expected - a.expected || b.planned - a.planned);

  const unpriced = stops.filter(
    (a) => claimsAPlace(a.type) && a.actualCost === undefined && !isPriceKnown(a),
  ).length;
  return { summary, days, types, dailyShare, unpriced };
}
