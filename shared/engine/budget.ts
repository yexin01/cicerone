/** Budget arithmetic. Amounts are for the whole party, in the itinerary currency. */

import { ActivityTypeSchema } from '../schemas.ts';
import type { ActivityType, Itinerary } from '../schemas.ts';
import { getSelectedOption } from './transport.ts';

export interface BudgetSummary {
  currency: string;
  /** Actual cost where recorded, the estimate otherwise, plus transport. */
  total: number;
  /** Every estimate plus transport: what the plan expected. */
  planned: number;
  /** Sum of the recorded actual costs: what has been spent. */
  actual: number;
  /** Cost of the selected transport options (also counted in `byType.transport`). */
  transport: number;
  byType: Record<ActivityType, number>;
  byDay: Array<{ dayNumber: number; total: number }>;
  perPerson: number;
  perDayAverage: number;
  /** Budget minus total; negative when over. 0 when there is no budget. */
  remaining: number;
  overBudget: boolean;
  hasBudget: boolean;
}

// `|| 0` turns the -0 left by floating-point sums into 0, which would otherwise print as "-€0".
const cents = (value: number) => Math.round(value * 100) / 100 || 0;
const money = (value: number | undefined) => (value !== undefined && Number.isFinite(value) ? value : 0);

export function computeBudget(itinerary: Itinerary): BudgetSummary {
  const byType = Object.fromEntries(ActivityTypeSchema.options.map((type) => [type, 0])) as Record<
    ActivityType,
    number
  >;
  let total = 0;
  let planned = 0;
  let actual = 0;
  let transport = 0;

  const byDay = itinerary.days.map((day) => {
    let dayTotal = 0;
    day.activities.forEach((activity, i) => {
      const spent = money(activity.actualCost ?? activity.estimatedCost);
      dayTotal += spent;
      planned += money(activity.estimatedCost);
      actual += money(activity.actualCost);
      byType[activity.type] += spent;

      // The last stop of a day has nowhere to travel to.
      if (i === day.activities.length - 1) return;
      const fare = money(getSelectedOption(activity.leg)?.cost);
      dayTotal += fare;
      planned += fare;
      transport += fare;
      byType.transport += fare;
    });
    total += dayTotal;
    return { dayNumber: day.dayNumber, total: cents(dayTotal) };
  });

  for (const type of ActivityTypeSchema.options) byType[type] = cents(byType[type]);

  const budget = money(itinerary.totalBudget);
  const hasBudget = budget > 0;
  const travelers = Math.max(1, itinerary.travelers ?? 1);
  return {
    currency: itinerary.currency,
    total: cents(total),
    planned: cents(planned),
    actual: cents(actual),
    transport: cents(transport),
    byType,
    byDay,
    perPerson: cents(total / travelers),
    perDayAverage: itinerary.days.length > 0 ? cents(total / itinerary.days.length) : 0,
    remaining: hasBudget ? cents(budget - total) : 0,
    overBudget: hasBudget && cents(total) > budget,
    hasBudget,
  };
}
