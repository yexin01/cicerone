/** What the routing providers share: units, splitting a day into requests and kinds of failure. */
import { haversineMeters } from '../../../shared/engine/geo.ts';
import type { TransportOption, TravelMode } from '../../../shared/schemas.ts';
import type { ChainQuery, RoutePoint, RoutingProvider } from '../../types.ts';
import { NotAskedError } from '../upstream.ts';

export interface LegAnswer {
  options: TransportOption[];
  /**
   * Modes the provider looked for in vain, which is more than not knowing: an estimate would put a
   * road where there is none.
   */
  unreachable: TravelMode[];
}

/** How a provider takes part in the fallback chain. */
export interface ChainedProvider extends RoutingProvider {
  /** `computeChain` for providers that can tell where there is no way. */
  routeLegs?(q: ChainQuery): Promise<LegAnswer[]>;
  /** Travel modes the provider can route; unset means all of them. */
  readonly modes?: readonly TravelMode[];
  /** Takes every mode in one call (Google only asks for transit where the walk is long). */
  readonly jointModes?: boolean;
}

export const MODE_LABELS: Readonly<Record<TravelMode, string>> = {
  walk: 'Walk',
  transit: 'Public transport',
  drive: 'Drive',
  bicycle: 'Bicycle',
};

/** A taxi takes about as long as driving. There is none for a drive of no length. */
export function taxiFrom(drive: TransportOption): TransportOption | null {
  return drive.distanceMeters ? { ...drive, id: 'taxi', mode: 'taxi', label: 'Taxi' } : null;
}

/** Whole minutes, rounded up (the epsilon absorbs floating point noise such as 960.0000001 s). */
export const minutesUp = (seconds: number) => Math.max(0, Math.ceil(seconds / 60 - 1e-6));

export interface Run {
  /** Index of the run's first point, which is also the index of its first leg. */
  start: number;
  points: RoutePoint[];
}

/**
 * Splits a chain into requests: stretches of consecutive points the router can take, no longer than
 * `maxPoints`. Neighbouring requests share a point, so no leg is lost at a boundary.
 */
export function routableRuns(
  points: readonly RoutePoint[],
  usable: (point: RoutePoint) => boolean,
  maxPoints: number,
): Run[] {
  const runs: Run[] = [];
  let current: RoutePoint[] = [];
  let start = 0;
  const flush = () => {
    if (current.length > 1) runs.push({ start, points: current });
  };
  points.forEach((point, i) => {
    if (!usable(point)) {
      flush();
      current = [];
      return;
    }
    if (current.length === maxPoints) {
      flush();
      start = i - 1;
      current = current.slice(-1);
    }
    if (current.length === 0) start = i;
    current.push(point);
  });
  flush();
  return runs;
}

/** The hop that is likeliest to have no route: the longest one, which may cross the sea. */
function longestHop(points: readonly RoutePoint[]): number {
  let longest = { index: Math.floor((points.length - 2) / 2), meters: 0 };
  points.slice(1).forEach(({ location }, index) => {
    const from = points[index]?.location;
    const meters = from && location ? haversineMeters(from, location) : 0;
    if (meters > longest.meters) longest = { index, meters };
  });
  return longest.index;
}

/**
 * Routes a run in one request. When the router finds no route for it, the longest hop is taken out,
 * and so on until the unroutable pair is isolated, so one unreachable stop does not lose the whole
 * day. The number of extra requests is bounded: in a region without any coverage every request fails.
 *
 * A leg is `null` when the router has no route for that pair and `undefined` when nobody knows: we
 * gave up asking, or were stopped before the answer came.
 */
export async function routeRun<T>(
  points: readonly RoutePoint[],
  request: (run: readonly RoutePoint[]) => Promise<T[] | null>,
  budget: { requests: number } = { requests: 8 },
): Promise<(T | null | undefined)[]> {
  const found = await request(points);
  if (found) return found;
  const count = points.length - 1;
  if (count <= 1) return [null];
  const gap = longestHop(points);
  const parts = [points.slice(0, gap + 1), points.slice(gap, gap + 2), points.slice(gap + 1)].filter(
    (part) => part.length > 1,
  );
  if (budget.requests < parts.length) return new Array<undefined>(count).fill(undefined);
  budget.requests -= parts.length;
  // all at once, as each would wait for its turn again
  const legs = await Promise.all(
    parts.map((part) =>
      routeRun(part, request, budget).catch(() => new Array<undefined>(part.length - 1).fill(undefined)),
    ),
  );
  return legs.flat();
}

/** Our own queue for a public service is full: skip that router once without calling it "down". */
export class RouterBusyError extends NotAskedError {
  constructor() {
    super('rate_limited', 'The route service is busy. Please try again shortly.');
  }
}

/** Runs `work` for every mode; fails only when every mode failed or was stopped. */
export async function forEachMode<M extends TravelMode>(
  modes: readonly M[],
  work: (mode: M) => Promise<void>,
): Promise<void> {
  const results = await Promise.allSettled(modes.map((mode) => work(mode)));
  const failures = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
  if (modes.length > 0 && failures.length === modes.length) throw failures[0] as Error;
}
