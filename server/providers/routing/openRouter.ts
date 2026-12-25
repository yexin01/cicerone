/**
 * What OSRM and Valhalla have in common. Their public servers ask for at most about one request per
 * second, so every request goes through one queue per server, and every routed pair is cached
 * (OpenStreetMap data may be stored). Neither has public transport.
 */
import type { LatLng, TransportOption, TravelMode } from '../../../shared/schemas.ts';
import { createQueue } from '../../lib/concurrency.ts';
import { AppError, throwIfAborted } from '../../lib/errors.ts';
import type { ChainQuery, MatrixQuery, MatrixResult, RoutePoint } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { paceFor } from '../pace.ts';
import { isOutage } from '../upstream.ts';
import {
  forEachMode,
  MODE_LABELS,
  minutesUp,
  routableRuns,
  RouterBusyError,
  routeRun,
  taxiFrom,
  type ChainedProvider,
} from './common.ts';

export type OpenMode = Exclude<TravelMode, 'transit'>;

export interface OpenLeg {
  seconds: number;
  meters: number;
  /** Precision 5. */
  polyline?: string;
}

export interface OpenTable {
  seconds: (number | null)[][];
  meters: (number | null)[][];
}

export interface OpenBackend {
  id: 'osrm' | 'valhalla';
  name: string;
  baseUrl: string;
  /** Most locations in one route request. */
  maxPoints: number;
  /** The legs between consecutive points, or `null` when there is no route for this run. */
  route(points: LatLng[], mode: OpenMode, signal: AbortSignal | undefined): Promise<OpenLeg[] | null>;
  table(points: LatLng[], mode: OpenMode, signal: AbortSignal | undefined): Promise<OpenTable | null>;
}

/** Beyond this backlog a caller would wait too long; it is better served by the next provider. */
const POLITE = { concurrency: 1, minIntervalMs: 1_000, maxWaiting: 20 };
const CACHE_SECONDS = 86_400;

/** About one metre: enough to recognise the same stop again. */
const place = ({ lat, lng }: LatLng) => `${lat.toFixed(5)},${lng.toFixed(5)}`;
const hasLocation = (point: RoutePoint) => point.location !== undefined;
const locationsOf = (points: readonly RoutePoint[]) => points.map((p) => p.location as LatLng);

export function createOpenRouter(ctx: ProviderContext, backend: OpenBackend): ChainedProvider {
  const pace = paceFor(backend.baseUrl, POLITE);
  const queue = createQueue(pace);
  let queued = 0;
  let outages = 0;
  const namespace = `${backend.id}:${backend.baseUrl}`;

  async function polite<T>(work: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    if (queued >= pace.maxWaiting) throw new RouterBusyError();
    queued++;
    const before = outages;
    try {
      return await queue.run(async () => {
        // what was already waiting when the server failed is not sent after it
        if (outages !== before) {
          throw new AppError('upstream_error', 'The route service is not answering.');
        }
        try {
          return await work();
        } catch (err) {
          if (isOutage(err)) outages++;
          throw err;
        }
      }, signal);
    } finally {
      queued--;
    }
  }

  async function legsFor(points: readonly RoutePoint[], mode: OpenMode, signal: AbortSignal | undefined) {
    const legs = new Array<OpenLeg | null | undefined>(Math.max(0, points.length - 1));
    for (const { start, points: run } of routableRuns(points, hasLocation, backend.maxPoints)) {
      const locations = locationsOf(run);
      const keys = locations
        .slice(1)
        .map((to, i) => `${namespace}:${mode}:${place(locations[i] as LatLng)}>${place(to)}`);
      const cached = await Promise.all(keys.map((key) => ctx.cache.get<OpenLeg | null>(key)));
      cached.forEach((leg, i) => (legs[start + i] = leg));
      const first = cached.indexOf(undefined);
      if (first < 0) continue;

      // one request from the first unknown pair to the last one
      const span = run.slice(first, cached.lastIndexOf(undefined) + 2);
      const found = await routeRun(span, (part) => {
        const stops = locationsOf(part);
        // identical concurrent requests share one place in the queue
        return ctx.cache.wrap(`${namespace}:run:${mode}:${stops.map(place).join(';')}`, 30, () =>
          polite(() => backend.route(stops, mode, signal), signal),
        );
      });
      await Promise.all(
        found.map(async (leg, i) => {
          legs[start + first + i] = leg;
          const key = keys[first + i];
          if (key && leg !== undefined) await ctx.cache.set(key, leg, CACHE_SECONDS);
        }),
      );
    }
    return legs;
  }

  function option(mode: OpenMode, leg: OpenLeg): TransportOption {
    return {
      id: mode,
      mode,
      label: MODE_LABELS[mode],
      durationMinutes: minutesUp(leg.seconds),
      distanceMeters: Math.round(leg.meters),
      ...(mode === 'drive' ? {} : { cost: 0 }),
      ...(leg.polyline ? { polyline: leg.polyline } : {}),
      source: backend.id,
    };
  }

  async function computeChain(q: ChainQuery): Promise<TransportOption[][]> {
    throwIfAborted(q.signal);
    const modes = [...new Set(q.modes)].filter((mode): mode is OpenMode => mode !== 'transit');
    const routed = new Map<OpenMode, (OpenLeg | null | undefined)[]>();
    await forEachMode(modes, async (mode) => {
      routed.set(mode, await legsFor(q.points, mode, q.signal));
    });
    throwIfAborted(q.signal);
    return Array.from({ length: Math.max(0, q.points.length - 1) }, (_, i) =>
      modes.flatMap((mode) => {
        const leg = routed.get(mode)?.[i];
        if (!leg) return [];
        const routedOption = option(mode, leg);
        const taxi = mode === 'drive' ? taxiFrom(routedOption) : null;
        return taxi ? [routedOption, taxi] : [routedOption];
      }),
    );
  }

  async function computeMatrix({ points, mode, signal }: MatrixQuery): Promise<MatrixResult> {
    const blank = () => points.map((_, i) => points.map((_, j): number | null => (i === j ? 0 : null)));
    const durationsMinutes = blank();
    const distancesMeters = blank();
    const result = { durationsMinutes, distancesMeters };
    const used = points.flatMap(({ location }, index) => (location ? [{ location, index }] : []));
    if (mode === 'transit' || used.length < 2) return result;

    const stops = used.map((u) => u.location);
    const table = await ctx.cache.wrap(
      `${namespace}:table:${mode}:${stops.map(place).join(';')}`,
      CACHE_SECONDS,
      () => polite(() => backend.table(stops, mode, signal), signal),
    );
    used.forEach((from, i) => {
      used.forEach((to, j) => {
        if (i === j) return;
        const seconds = table?.seconds[i]?.[j];
        const meters = table?.meters[i]?.[j];
        const durations = durationsMinutes[from.index];
        const distances = distancesMeters[from.index];
        if (durations && typeof seconds === 'number') durations[to.index] = minutesUp(seconds);
        if (distances && typeof meters === 'number') distances[to.index] = Math.round(meters);
      });
    });
    return result;
  }

  return {
    id: backend.id,
    modes: ['walk', 'bicycle', 'drive'],
    async computeLeg(q) {
      const { origin, destination, ...rest } = q;
      const [leg] = await computeChain({ ...rest, points: [origin, destination] });
      return leg ?? [];
    },
    computeChain,
    computeMatrix,
    attribution: () => `© OpenStreetMap contributors · Routing by ${backend.name}`,
  };
}
