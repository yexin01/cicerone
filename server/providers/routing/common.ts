/** What the routing providers share: units, splitting a day into requests and kinds of failure. */
import type { TransportOption, TravelMode } from '../../../shared/schemas.ts';
import { AppError } from '../../lib/errors.ts';
import type { RoutePoint, RoutingProvider } from '../../types.ts';

/** How a provider takes part in the fallback chain. */
export interface ChainedProvider extends RoutingProvider {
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

/**
 * Routes a run in one request. When the router finds no route for it, the run is halved until the
 * unroutable pair is isolated, so one unreachable stop does not lose the whole day. The number of extra
 * requests is bounded: in a region without any coverage every request fails.
 *
 * A leg is `null` when the router has no route for that pair and `undefined` when we gave up asking.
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
  if (budget.requests < 2) return new Array<undefined>(count).fill(undefined);
  budget.requests -= 2;
  const middle = Math.ceil(count / 2);
  const head = await routeRun(points.slice(0, middle + 1), request, budget);
  const tail = await routeRun(points.slice(middle), request, budget);
  return [...head, ...tail];
}

/** Our own queue for a public service is full: skip that router once without calling it "down". */
export class RouterBusyError extends AppError {
  constructor() {
    super('rate_limited', 'The route service is busy. Please try again shortly.');
  }
}

export function upstreamStatus(err: unknown): number | undefined {
  if (!(err instanceof AppError)) return undefined;
  return (err.details as { upstreamStatus?: number } | undefined)?.upstreamStatus;
}

/** Whether a failure says the service is unusable right now, rather than refusing one request. */
export function isOutage(err: unknown): boolean {
  if (err instanceof RouterBusyError) return false;
  if (err instanceof AppError && err.code === 'aborted') return false;
  const status = upstreamStatus(err);
  return status === undefined || status >= 500 || [401, 403, 408, 429].includes(status);
}

/** Runs `work` for every mode; fails only when every mode failed. */
export async function forEachMode<M extends TravelMode>(
  modes: readonly M[],
  work: (mode: M) => Promise<void>,
): Promise<void> {
  const results = await Promise.allSettled(modes.map((mode) => work(mode)));
  const failures = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
  const aborted = failures.find((err) => err instanceof AppError && err.code === 'aborted');
  if (aborted) throw aborted as Error;
  if (modes.length > 0 && failures.length === modes.length) throw failures[0] as Error;
}
