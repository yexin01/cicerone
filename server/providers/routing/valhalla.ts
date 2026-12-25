/** Valhalla. By default the public FOSSGIS server; `VALHALLA_URL` points at another one. */
import { z } from 'zod';
import { decodePolyline, encodePolyline } from '../../../shared/engine/geo.ts';
import type { LatLng } from '../../../shared/schemas.ts';
import { AppError } from '../../lib/errors.ts';
import type { ProviderContext } from '../context.ts';
import type { ChainedProvider } from './common.ts';
import { createOpenRouter, type OpenMode } from './openRouter.ts';

const PUBLIC_ROOT = 'https://valhalla1.openstreetmap.de';
const COSTING: Record<OpenMode, string> = { walk: 'pedestrian', bicycle: 'bicycle', drive: 'auto' };

const RouteResponse = z.object({
  trip: z.object({
    legs: z.array(
      z.object({
        summary: z.object({ time: z.number(), length: z.number() }),
        shape: z.string().optional(),
      }),
    ),
  }),
});
const Cells = z.array(z.array(z.number().nullable()));
const TableResponse = z.object({
  sources_to_targets: z.union([
    // compact form (`verbose: false`)
    z.object({ durations: Cells, distances: Cells }),
    z.array(z.array(z.object({ time: z.number().nullable(), distance: z.number().nullable() }))),
  ]),
});
/** Valhalla describes "no path", "no road nearby" and the like with status 400 and an error code. */
const Refusal = z.object({ error_code: z.number() });

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (parsed.success) return parsed.data;
  throw new AppError('upstream_error', 'The route service sent an unreadable answer.', {
    cause: parsed.error,
  });
}

const location = ({ lat, lng }: LatLng) => ({ lat, lon: lng });
const metres = (km: number | null) => (km === null ? null : km * 1000);

/** Valhalla encodes with precision 6; everything we hand on uses 5. */
function line(shape: string | undefined): string | undefined {
  const path = shape ? decodePolyline(shape, 6) : [];
  return path.length > 1 ? encodePolyline(path) : undefined;
}

export function createValhallaRouting(ctx: ProviderContext): ChainedProvider {
  const root = (ctx.env.valhallaUrl ?? PUBLIC_ROOT).replace(/\/+$/, '');

  /** The answer, or `null` when Valhalla finds no route. */
  async function post(path: string, body: object, signal: AbortSignal | undefined): Promise<unknown> {
    const data = await ctx.http.fetchJson<unknown>(`${root}/${path}`, {
      method: 'POST',
      // the maintainers ask applications to say who they are
      headers: { 'Content-Type': 'application/json', 'X-Client-Id': 'cicerone' },
      body: JSON.stringify(body),
      signal,
      label: `valhalla.${path}`,
      retries: 0,
      timeoutMs: 6_000,
      okStatuses: [400],
    });
    const refusal = Refusal.safeParse(data);
    if (!refusal.success) return data;
    ctx.logger.debug('valhalla found no route', { code: refusal.data.error_code });
    return null;
  }

  return createOpenRouter(ctx, {
    id: 'valhalla',
    name: 'Valhalla',
    baseUrl: root,
    // the default server limit for car routes
    maxPoints: 20,
    async route(points, mode, signal) {
      const data = await post(
        'route',
        {
          locations: points.map((p) => ({ ...location(p), type: 'break' })),
          costing: COSTING[mode],
          units: 'kilometers',
          directions_type: 'none',
        },
        signal,
      );
      if (data === null) return null;
      const { legs } = parse(RouteResponse, data).trip;
      if (legs.length !== points.length - 1) {
        throw new AppError('upstream_error', 'The route service sent an unreadable answer.');
      }
      return legs.map((leg) => ({
        seconds: leg.summary.time,
        meters: leg.summary.length * 1000,
        polyline: line(leg.shape),
      }));
    },
    async table(points, mode, signal) {
      const data = await post(
        'sources_to_targets',
        {
          sources: points.map(location),
          targets: points.map(location),
          costing: COSTING[mode],
          units: 'kilometers',
          verbose: false,
        },
        signal,
      );
      if (data === null) return null;
      const cells = parse(TableResponse, data).sources_to_targets;
      if (!Array.isArray(cells)) {
        return { seconds: cells.durations, meters: cells.distances.map((row) => row.map(metres)) };
      }
      return {
        seconds: cells.map((row) => row.map((cell) => cell.time)),
        meters: cells.map((row) => row.map((cell) => metres(cell.distance))),
      };
    },
  });
}
