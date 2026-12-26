/** The figures in a day's header. Each says whether it rests on estimates. */

import { distinctWarnings } from '../../../lib/trip/labels.ts';
import { getSelectedOption } from '../../../../shared/engine/transport.ts';
import type { DayPlan } from '../../../../shared/schemas.ts';
import { clock, daySpans } from './clock.ts';

export interface DayStats {
  stops: number;
  /** First start to last end. */
  outFrom: string | null;
  outUntil: string | null;
  minutesOut: number | null;
  /** Sum of the chosen walking legs; `null` when none has a distance. */
  walkMeters: number | null;
  walkEstimated: boolean;
  spend: number;
  spendEstimated: boolean;
  attention: number;
}

/** Problems and warnings of a day's stops, counted as the trip header and the Health panel count them. */
export const toCheck = ({ activities }: DayPlan): number =>
  activities.flatMap((a) => distinctWarnings(a.warnings ?? [])).filter((w) => w.severity !== 'info').length;

const amount = (value: number | undefined) => (value !== undefined && Number.isFinite(value) ? value : 0);

export function dayStats(day: DayPlan): DayStats {
  const spans = daySpans(day.activities).filter((span) => span !== null);
  const first = spans.length > 0 ? Math.min(...spans.map((s) => s.start)) : null;
  const last = spans.length > 0 ? Math.max(...spans.map((s) => s.end)) : null;

  let walkMeters: number | null = null;
  let walkEstimated = false;
  let spend = 0;
  let spendEstimated = false;
  day.activities.forEach((activity, i) => {
    spend += amount(activity.actualCost ?? activity.estimatedCost);
    if (activity.actualCost === undefined && activity.estimatedCost > 0) spendEstimated = true;
    // The last stop of a day has nowhere to travel to.
    if (i === day.activities.length - 1) return;
    const leg = getSelectedOption(activity.leg);
    if (!leg) return;
    spend += amount(leg.cost);
    if (amount(leg.cost) > 0) spendEstimated = true;
    if (leg.mode === 'walk' && leg.distanceMeters !== undefined) {
      walkMeters = (walkMeters ?? 0) + leg.distanceMeters;
      walkEstimated ||= leg.source === 'estimate' || leg.source === 'llm';
    }
  });

  return {
    stops: day.activities.length,
    outFrom: first === null ? null : clock(first),
    outUntil: last === null ? null : clock(last),
    minutesOut: first === null || last === null ? null : last - first,
    walkMeters,
    walkEstimated,
    spend: Math.round(spend * 100) / 100,
    spendEstimated,
    attention: toCheck(day),
  };
}
