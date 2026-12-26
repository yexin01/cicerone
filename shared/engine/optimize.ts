/** Reorders the flexible stops of a day to cut travel. */

import type { Activity, DayPlan, LatLng } from '../schemas.ts';
import { haversineMeters, TRAVEL_PROFILES } from './geo.ts';
import { isTimeBound } from './internal.ts';

export interface OptimizeOptions {
  /** `matrixMinutes[i][j]` = travel from `day.activities[i]` to `day.activities[j]`; null = unknown. */
  matrixMinutes?: (number | null)[][];
  start?: LatLng;
  end?: LatLng;
}

export interface OptimizeResult {
  /** A permutation of the day's activity ids (the original order unless `changed`). */
  activityIds: string[];
  beforeMinutes: number;
  afterMinutes: number;
  changed: boolean;
}

/** Exhaustive search is instant up to this many movable stops in a row. */
const EXACT_LIMIT = 8;
const MIN_SAVING_MINUTES = 5;
const MIN_SAVING_RATIO = 0.1;

/** A node is an index into the day, or one of the two outer endpoints. */
type Node = number | 'start' | 'end';
type Cost = (from: Node | null, to: Node | null) => number;

/**
 * Stops that keep their position: fixed ones, those bound to their hour (journeys, meals, nights out,
 * what is meant for the evening or was given a time), and anything that cannot be placed on the map.
 */
export function isOrderAnchor(activity: Activity): boolean {
  return activity.isLocked || activity.type === 'blocked' || isTimeBound(activity) || !activity.coordinates;
}

function walkingMinutes(a: LatLng, b: LatLng): number {
  const { detour, urbanKmh } = TRAVEL_PROFILES.walk;
  return ((haversineMeters(a, b) * detour) / (urbanKmh * 1000)) * 60;
}

function costFunction(activities: Activity[], opts: OptimizeOptions): Cost {
  const location = (node: Node) =>
    node === 'start' ? opts.start : node === 'end' ? opts.end : activities[node]?.coordinates;
  return (from, to) => {
    if (from === null || to === null) return 0;
    if (typeof from === 'number' && typeof to === 'number') {
      const known = opts.matrixMinutes?.[from]?.[to];
      if (typeof known === 'number' && Number.isFinite(known) && known >= 0) return known;
    }
    const a = location(from);
    const b = location(to);
    return a && b ? walkingMinutes(a, b) : 0;
  };
}

function pathMinutes(path: ReadonlyArray<Node | null>, cost: Cost): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) total += cost(path[i - 1] ?? null, path[i] ?? null);
  return total;
}

const BETTER = 1e-9;

/** Every order there is, except those that are already longer than the best one part of the way. */
function exactOrder(run: number[], left: Node | null, right: Node | null, cost: Cost): number[] {
  let best = run;
  let bestLength = pathMinutes([left, ...run, right], cost);
  const visit = (chosen: number[], length: number, remaining: number[]) => {
    const last = chosen.at(-1) ?? left;
    if (remaining.length === 0) {
      const total = length + cost(last, right);
      if (total < bestLength - BETTER) {
        best = chosen;
        bestLength = total;
      }
      return;
    }
    remaining.forEach((node, i) => {
      const next = length + cost(last, node);
      if (next >= bestLength - BETTER) return;
      visit(
        [...chosen, node],
        next,
        remaining.filter((_, j) => j !== i),
      );
    });
  };
  visit([], 0, run);
  return best;
}

/** Nearest neighbour from every possible first stop, then 2-opt and single-stop moves. */
function heuristicOrder(
  run: number[],
  left: Node | null,
  cost: Cost,
  length: (order: number[]) => number,
): number[] {
  const nearestNeighbour = (first: number) => {
    const order = [first];
    const remaining = run.filter((n) => n !== first);
    while (remaining.length > 0) {
      const from = order[order.length - 1]!;
      let pick = 0;
      for (let i = 1; i < remaining.length; i++) {
        if (cost(from, remaining[i]!) < cost(from, remaining[pick]!)) pick = i;
      }
      order.push(...remaining.splice(pick, 1));
    }
    return order;
  };

  const starts = left === null ? run : [...run].sort((a, b) => cost(left, a) - cost(left, b)).slice(0, 3);
  let best = run;
  let bestLength = length(run);
  for (const candidate of starts.map(nearestNeighbour)) {
    const total = length(candidate);
    if (total < bestLength - BETTER) {
      best = candidate;
      bestLength = total;
    }
  }

  // Costs may be asymmetric, so each candidate is measured in full.
  for (let improved = true; improved;) {
    improved = false;
    for (let i = 0; i < best.length; i++) {
      for (let j = 0; j < best.length; j++) {
        if (i === j) continue;
        const reversed = [...best];
        if (i < j) reversed.splice(i, j - i + 1, ...best.slice(i, j + 1).reverse());
        const moved = [...best];
        moved.splice(j, 0, ...moved.splice(i, 1));
        for (const candidate of [reversed, moved]) {
          const total = length(candidate);
          if (total < bestLength - BETTER) {
            best = candidate;
            bestLength = total;
            improved = true;
          }
        }
      }
    }
  }
  return best;
}

/**
 * Minimises travel inside each run of movable stops between anchors. Reports a change only when it
 * saves at least 5 minutes or 10% of the day's travel.
 */
export function optimizeDayOrder(day: DayPlan, opts: OptimizeOptions = {}): OptimizeResult {
  const { activities } = day;
  const cost = costFunction(activities, opts);
  const startNode: Node | null = opts.start ? 'start' : null;
  const endNode: Node | null = opts.end ? 'end' : null;
  const original = activities.map((_, i) => i);
  const order = [...original];

  let runStart = 0;
  for (let i = 0; i <= activities.length; i++) {
    const activity = activities[i];
    if (activity && !isOrderAnchor(activity)) continue;
    const run = original.slice(runStart, i);
    if (run.length > 0) {
      const left = runStart > 0 ? runStart - 1 : startNode;
      const right = i < activities.length ? i : endNode;
      const length = (candidate: number[]) => pathMinutes([left, ...candidate, right], cost);
      const best =
        run.length <= EXACT_LIMIT
          ? exactOrder(run, left, right, cost)
          : heuristicOrder(run, left, cost, length);
      order.splice(runStart, run.length, ...best);
    }
    runStart = i + 1;
  }

  const total = (nodes: number[]) => pathMinutes([startNode, ...nodes, endNode], cost);
  const before = total(original);
  const after = total(order);
  const saving = before - after;
  const changed = saving >= MIN_SAVING_MINUTES || (saving > BETTER && saving >= before * MIN_SAVING_RATIO);
  const round = (minutes: number) => Math.round(minutes * 10) / 10;
  return {
    activityIds: (changed ? order : original).map((i) => activities[i]!.id),
    beforeMinutes: round(before),
    afterMinutes: round(changed ? after : before),
    changed,
  };
}
