/**
 * What OSRM and Valhalla have in common. Their public servers ask for at most about one request per
 * second, so every request goes through one queue per server, and every routed pair is cached
 * (OpenStreetMap data may be stored). Neither has public transport.
 */
import { encodePolyline, haversineMeters, simplifyPath } from '../../../shared/engine/geo.ts';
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
  type LegAnswer,
} from './common.ts';

export type OpenMode = Exclude<TravelMode, 'transit'>;

export interface OpenLeg {
  seconds: number;
  meters: number;
  /** Precision 5. */
  polyline?: string;
  /** Meters from either place to where the router starts and ends, on the nearest road it can use. */
  gaps?: [number, number];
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

/**
 * The public servers allow one start a second, however long the answers take. Whoever comes after
 * eight others would not get one within the time that `chain.ts` has, and the next router is free.
 */
const POLITE = { concurrency: 3, minIntervalMs: 1_000, maxWaiting: 8 };
const CACHE_SECONDS = 86_400;

/** How far from such a road a place may be. The rest is walked: from the car park, or into the park. */
const NEAR_METERS: Record<OpenMode, number> = { walk: 1_000, bicycle: 500, drive: 500 };
/** A long way may end farther off, at the last car park before a village without cars. */
const PART_OF_WAY = 0.1;
/** Nobody walks faster than this, meters a second, or shorter than straight ahead. */
const FASTEST_WALK = 1.5;
/** As close as this, a path that the map does not have is likelier than none at all. */
const SHORT_WALK_METERS = 2_000;
/** This far from any road, the server knows another part of the world. */
const NOT_COVERED_METERS = 100_000;

/**
 * Routers set off from the nearest road, however far away it is. Any two places in Venice share the
 * same car park that way, and the drive between them takes no time at all.
 */
function checked(leg: OpenLeg, from: LatLng, to: LatLng, mode: OpenMode): OpenLeg | null | undefined {
  const { gaps: [before, after] = [0, 0], ...route } = leg;
  const direct = haversineMeters(from, to);
  const gap = Math.max(before, after);
  if (gap > NOT_COVERED_METERS) return undefined;
  if (gap > Math.max(NEAR_METERS[mode], direct * PART_OF_WAY)) return null;
  if (mode === 'walk') {
    const meters = Math.max(route.meters, direct);
    return { ...route, meters, seconds: Math.max(route.seconds, direct / FASTEST_WALK) };
  }
  // no use where walking to the car and from it is as far as the whole way
  return before + after > 0 && before + after >= direct ? null : route;
}

/**
 * The line to draw. Routers describe every bend, which for a tour by car is more than a browser can
 * store. What is left out is not seen at the size that shows the whole way, nor in its streets.
 */
export function lineOf(path: readonly LatLng[], meters: number): string | undefined {
  return path.length > 1 ? encodePolyline(simplifyPath(path, Math.max(3, meters / 10_000))) : undefined;
}

/** About one metre: enough to recognise the same stop again. */
const place = ({ lat, lng }: LatLng) => `${lat.toFixed(5)},${lng.toFixed(5)}`;
const hasLocation = (point: RoutePoint) => point.location !== undefined;
const locationsOf = (points: readonly RoutePoint[]) => points.map((p) => p.location as LatLng);
const isShort = (points: readonly RoutePoint[], i: number) => {
  const [from, to] = [points[i]?.location, points[i + 1]?.location];
  return from !== undefined && to !== undefined && haversineMeters(from, to) <= SHORT_WALK_METERS;
};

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
        return ctx.cache.wrap(`${namespace}:run:${mode}:${stops.map(place).join(';')}`, 30, async () => {
          const route = await polite(() => backend.route(stops, mode, signal), signal);
          return (
            route?.map((leg, i) => checked(leg, stops[i] as LatLng, stops[i + 1] as LatLng, mode)) ?? null
          );
        });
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

  async function routeLegs(q: ChainQuery): Promise<LegAnswer[]> {
    throwIfAborted(q.signal);
    const modes = [...new Set(q.modes)].filter((mode): mode is OpenMode => mode !== 'transit');
    const routed = new Map<OpenMode, (OpenLeg | null | undefined)[]>();
    await forEachMode(modes, async (mode) => {
      routed.set(mode, await legsFor(q.points, mode, q.signal));
    });
    return Array.from({ length: Math.max(0, q.points.length - 1) }, (_, i) => ({
      options: modes.flatMap((mode) => {
        const leg = routed.get(mode)?.[i];
        if (!leg) return [];
        const routedOption = option(mode, leg);
        const taxi = mode === 'drive' ? taxiFrom(routedOption) : null;
        return taxi ? [routedOption, taxi] : [routedOption];
      }),
      unreachable: modes.filter(
        (mode) => routed.get(mode)?.[i] === null && !(mode === 'walk' && isShort(q.points, i)),
      ),
    }));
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
      const [leg] = await routeLegs({ ...rest, points: [origin, destination] });
      return leg?.options ?? [];
    },
    computeChain: async (q) => (await routeLegs(q)).map((leg) => leg.options),
    routeLegs,
    computeMatrix,
    attribution: () => `© OpenStreetMap contributors · Routing by ${backend.name}`,
  };
}
