/** Travel legs between consecutive stops: routed where possible, estimated from the map otherwise. */
import {
  addDays,
  estimateLegOptions,
  formatTime,
  MINUTES_PER_DAY,
  pickDefaultOption,
  zonedDateTimeToUtc,
  timelineStarts,
} from '../../../shared/engine/index.ts';
import {
  TransportOptionSchema,
  type Activity,
  type TransportOption,
  type TravelLeg,
  type TravelMode,
  type TravelPreferences,
} from '../../../shared/schemas.ts';
import { computeLegChain } from '../../lib/routing.ts';
import type { AppDeps } from '../../types.ts';
import { tolerate } from './async.ts';

export interface TravelContext {
  modes: TravelMode[];
  preferences: TravelPreferences;
  currency: string;
  travelers?: number;
  timeZone?: string;
  languageCode?: string;
}

function toLeg(options: TransportOption[], ctx: TravelContext, computedAt?: string): TravelLeg | undefined {
  const usable = options.filter((option) => TransportOptionSchema.safeParse(option).success);
  const selected = pickDefaultOption(usable, ctx.preferences);
  if (!selected) return undefined;
  return { options: usable, selectedOptionId: selected.id, ...(computedAt ? { computedAt } : {}) };
}

function estimate(
  from: Activity,
  to: Activity,
  ctx: TravelContext,
  computedAt?: string,
): TravelLeg | undefined {
  if (!from.coordinates || !to.coordinates) return undefined;
  return toLeg(
    estimateLegOptions(from.coordinates, to.coordinates, {
      modes: ctx.modes,
      currency: ctx.currency,
      travelers: ctx.travelers,
    }),
    ctx,
    computedAt,
  );
}

function withLeg(activity: Activity, leg: TravelLeg | undefined): Activity {
  const next = { ...activity };
  if (leg) next.leg = leg;
  else delete next.leg;
  return next;
}

/** Map-distance legs: enough to compare candidate orders without asking the routing service. */
export function withEstimatedLegs(activities: Activity[], ctx: TravelContext): Activity[] {
  return activities.map((activity, i) => {
    const next = activities[i + 1];
    return withLeg(activity, next && estimate(activity, next, ctx));
  });
}

/**
 * When each leg of the day starts: as the stop before it ends, on the destination's clock. A stop
 * after midnight belongs to the next calendar day. Only transit depends on it, and the routing
 * provider moves dates its timetables do not cover to a typical week.
 */
export function departureTimes(
  activities: Activity[],
  date: string,
  timeZone: string | undefined,
): (string | undefined)[] {
  const starts = timelineStarts(activities);
  return activities.slice(0, -1).map((activity, i) => {
    const start = starts[i];
    if (!timeZone || start === null || start === undefined) return undefined;
    const end = start + activity.durationMinutes;
    const day = addDays(date, Math.floor(end / MINUTES_PER_DAY));
    return zonedDateTimeToUtc(day, formatTime(end % MINUTES_PER_DAY), timeZone).toISOString();
  });
}

/** Runs of consecutive stops that have coordinates, as [start, end) indexes. */
function locatedRuns(activities: Activity[]): [number, number][] {
  const runs: [number, number][] = [];
  let start = 0;
  for (let i = 0; i <= activities.length; i++) {
    if (activities[i]?.coordinates) continue;
    if (i - start > 1) runs.push([start, i]);
    start = i + 1;
  }
  return runs;
}

export async function withRoutedLegs(
  deps: AppDeps,
  activities: Activity[],
  date: string,
  ctx: TravelContext,
  /** What the next request may take; 0 when there is no time left for one. */
  ms: () => number,
  signal: AbortSignal,
): Promise<{ activities: Activity[]; estimated: number }> {
  const computedAt = deps.now().toISOString();
  const departures = departureTimes(activities, date, ctx.timeZone);
  const options = new Map<number, TransportOption[]>();

  for (const [start, end] of locatedRuns(activities)) {
    if (ms() <= 0) break;
    const points = activities.slice(start, end).map((a) => ({
      location: a.coordinates,
      ...(a.place?.provider === 'google' ? { placeId: a.place.id } : {}),
    }));
    const legs = await tolerate(
      (s) =>
        computeLegChain(deps.routing, {
          points,
          modes: ctx.modes,
          currency: ctx.currency,
          travelers: ctx.travelers,
          departureTime: departures[start],
          departureTimes: departures.slice(start, end - 1),
          languageCode: ctx.languageCode,
          signal: s,
        }),
      [] as TransportOption[][],
      ms(),
      signal,
    );
    legs.forEach((leg, i) => options.set(start + i, leg));
  }

  let estimated = 0;
  const result = activities.map((activity, i) => {
    const next = activities[i + 1];
    if (!next) return withLeg(activity, undefined);
    const leg = toLeg(options.get(i) ?? [], ctx, computedAt) ?? estimate(activity, next, ctx, computedAt);
    // the routing service may itself have fallen back to an estimate
    if (leg?.options.find((o) => o.id === leg.selectedOptionId)?.source === 'estimate') estimated++;
    return withLeg(activity, leg);
  });
  return { activities: result, estimated };
}
