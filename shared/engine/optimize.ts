/** Reorders the flexible stops of a day to cut travel, and groups stops into days by proximity. */

import type { Activity, DayPlan, LatLng } from '../schemas.ts';
import { haversineMeters, TRAVEL_PROFILES } from './geo.ts';
import { isForTheEvening } from './internal.ts';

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
 * Stops that keep their position: fixed or structural ones, meals, nights out and what is meant for
 * the evening (their time of day is the point), and anything that cannot be placed on the map.
 */
export function isOrderAnchor(activity: Activity): boolean {
  return (
    activity.isLocked ||
    activity.type === 'blocked' ||
    activity.type === 'logistics' ||
    activity.type === 'transport' ||
    activity.type === 'food' ||
    activity.type === 'nightlife' ||
    isForTheEvening(activity) ||
    !activity.coordinates
  );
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

/* ------------------------------------------------------------------ */
/* Clustering                                                          */
/* ------------------------------------------------------------------ */

interface ClusterPoint {
  id: string;
  location: LatLng;
}

const MAX_ITERATIONS = 50;

/**
 * Deterministic k-medoids. The result does not depend on input order; each group lists ids in input
 * order, and groups are ordered by their first member. Returns fewer than `k` groups only when there
 * are fewer than `k` points.
 */
export function clusterByProximity(points: ReadonlyArray<ClusterPoint>, k: number): string[][] {
  const count = Math.min(Math.floor(k), points.length);
  if (!(count >= 1)) return [];

  // Code-unit order: `localeCompare` would group differently on a server and in a browser.
  const sorted = [...points].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const distance = (a: number, b: number) => haversineMeters(sorted[a]!.location, sorted[b]!.location);
  const indexes = sorted.map((_, i) => i);
  const spread = (center: number, members: number[]) =>
    members.reduce((sum, m) => sum + distance(center, m), 0);
  const argMin = (values: number[], score: (v: number) => number) =>
    values.reduce((best, v) => (score(v) < score(best) ? v : best));

  // Farthest-point seeding, starting from the most central point.
  const medoids = [argMin(indexes, (i) => spread(i, indexes))];
  while (medoids.length < count) {
    const free = indexes.filter((i) => !medoids.includes(i));
    medoids.push(argMin(free, (i) => -Math.min(...medoids.map((m) => distance(i, m)))));
  }

  let groups: number[][] = [];
  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    groups = medoids.map((m) => [m]);
    for (const i of indexes) {
      if (medoids.includes(i)) continue;
      const nearest = argMin(
        medoids.map((_, c) => c),
        (c) => distance(i, medoids[c]!),
      );
      groups[nearest]!.push(i);
    }
    let moved = false;
    groups.forEach((members, c) => {
      const better = argMin([medoids[c]!, ...members], (m) => spread(m, members));
      if (better !== medoids[c]) {
        medoids[c] = better;
        moved = true;
      }
    });
    if (!moved) break;
  }

  const inputIndex = new Map(points.map((p, i) => [p.id, i]));
  const position = (id: string) => inputIndex.get(id) ?? 0;
  return groups
    .map((members) => members.map((i) => sorted[i]!.id).sort((a, b) => position(a) - position(b)))
    .sort((a, b) => position(a[0]!) - position(b[0]!));
}
