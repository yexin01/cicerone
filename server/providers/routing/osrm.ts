/**
 * OSRM. By default the public FOSSGIS servers that openstreetmap.org uses, one per profile; `OSRM_URL`
 * points at another root with the same `routed-foot` / `routed-bike` / `routed-car` layout.
 */
import { z } from 'zod';
import { decodePolyline, encodePolyline } from '../../../shared/engine/geo.ts';
import type { LatLng } from '../../../shared/schemas.ts';
import { AppError } from '../../lib/errors.ts';
import type { ProviderContext } from '../context.ts';
import type { ChainedProvider } from './common.ts';
import { createOpenRouter, type OpenMode } from './openRouter.ts';

const PUBLIC_ROOT = 'https://routing.openstreetmap.de';
const PROFILES: Record<OpenMode, string> = {
  walk: 'routed-foot',
  bicycle: 'routed-bike',
  drive: 'routed-car',
};
/** Answer codes that mean "there is no route", not "something is wrong". */
const NO_ROUTE = new Set(['NoRoute', 'NoSegment', 'NoTable']);

const RouteResponse = z.object({
  code: z.string(),
  routes: z
    .array(
      z.object({
        legs: z.array(
          z.object({
            distance: z.number(),
            duration: z.number(),
            steps: z.array(z.object({ geometry: z.string() })).default([]),
          }),
        ),
      }),
    )
    .optional(),
  /** One for each of our points, with how far it is from the road. */
  waypoints: z.array(z.object({ distance: z.number().optional() })).optional(),
});
const Cells = z.array(z.array(z.number().nullable()));
const TableResponse = z.object({
  code: z.string(),
  durations: Cells.optional(),
  distances: Cells.optional(),
});

const unreadable = (cause?: unknown) =>
  new AppError('upstream_error', 'The route service sent an unreadable answer.', { cause });

/** The body of a successful answer, or `null` when there is no route. */
function read<T extends { code: string }>(schema: z.ZodType<T>, data: unknown): T | null {
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw unreadable(parsed.error);
  if (parsed.data.code === 'Ok') return parsed.data;
  if (NO_ROUTE.has(parsed.data.code)) return null;
  throw new AppError('upstream_error', 'The route service refused the request.', {
    details: { upstreamStatus: 400, service: 'osrm' },
  });
}

/** The line of one leg, joined from its steps (the overview geometry is not split by leg). */
function legLine(steps: { geometry: string }[]): string | undefined {
  const path: LatLng[] = [];
  for (const step of steps) {
    for (const point of decodePolyline(step.geometry)) {
      const last = path.at(-1);
      if (last?.lat !== point.lat || last.lng !== point.lng) path.push(point);
    }
  }
  return path.length > 1 ? encodePolyline(path) : undefined;
}

export function createOsrmRouting(ctx: ProviderContext): ChainedProvider {
  const root = (ctx.env.osrmUrl ?? PUBLIC_ROOT).replace(/\/+$/, '');

  const get = (service: 'route' | 'table', mode: OpenMode, points: LatLng[]) =>
    `${root}/${PROFILES[mode]}/${service}/v1/driving/${points
      .map(({ lat, lng }) => `${Number(lng.toFixed(6))},${Number(lat.toFixed(6))}`)
      .join(';')}`;
  // no retries: the next provider is a better use of the time than a busy public server
  const options = (signal: AbortSignal | undefined, label: string) => ({
    signal,
    label,
    retries: 0,
    timeoutMs: 6_000,
    okStatuses: [400],
  });

  return createOpenRouter(ctx, {
    id: 'osrm',
    name: 'OSRM',
    baseUrl: root,
    maxPoints: 25,
    async route(points, mode, signal) {
      const data = await ctx.http.fetchJson<unknown>(get('route', mode, points), {
        ...options(signal, 'osrm.route'),
        // continue_straight=false: every stop is a stop, so a leg may set off in any direction
        query: { overview: false, geometries: 'polyline', steps: true, continue_straight: false },
      });
      const body = read(RouteResponse, data);
      if (!body) return null;
      const legs = body.routes?.[0]?.legs;
      if (legs?.length !== points.length - 1) throw unreadable();
      const gap = (i: number) => body.waypoints?.[i]?.distance ?? 0;
      return legs.map((leg, i) => ({
        seconds: leg.duration,
        meters: leg.distance,
        polyline: legLine(leg.steps),
        gaps: [gap(i), gap(i + 1)],
      }));
    },
    async table(points, mode, signal) {
      const data = await ctx.http.fetchJson<unknown>(get('table', mode, points), {
        ...options(signal, 'osrm.table'),
        query: { annotations: 'duration,distance' },
      });
      const body = read(TableResponse, data);
      if (!body) return null;
      return { seconds: body.durations ?? [], meters: body.distances ?? [] };
    },
  });
}
