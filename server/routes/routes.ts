/** Travel options between stops. Nothing here may be cached by clients. */
import { Hono } from 'hono';
import {
  LegsRequestSchema,
  LegsResponseSchema,
  MatrixRequestSchema,
  MatrixResponseSchema,
  type LegsRequest,
  type Waypoint,
} from '../../shared/api.ts';
import { zonedDateTimeToUtc } from '../../shared/engine/time.ts';
import type { TransportOption } from '../../shared/schemas.ts';
import { mapLimit } from '../lib/concurrency.ts';
import { AppError } from '../lib/errors.ts';
import { workLimit } from '../lib/rateLimit.ts';
import { computeLegChain } from '../lib/routing.ts';
import { jsonBody, jsonReply } from '../lib/validate.ts';
import type { AppDeps } from '../types.ts';

/** Stands in when a day of travel has no time of its own, so transit is not asked for "right now". */
const DEFAULT_DEPARTURE = '10:00';

/** The UTC instant of a local date and time in an IANA zone. */
function toInstant(date: string, time: string, timeZone: string): string {
  try {
    return zonedDateTimeToUtc(date, time, timeZone).toISOString();
  } catch (err) {
    throw new AppError('bad_request', 'Unknown date or time zone.', { cause: err });
  }
}

// The shared schemas leave these strings open, and they travel to the provider and into cache keys.
const short = (w: Waypoint) => (w.placeId?.length ?? 0) <= 300 && (w.address?.length ?? 0) <= 500;
const TOO_LONG = 'A place id, address or other text in this request is too long.';

const LegsSchema = LegsRequestSchema.refine(
  (r) =>
    (r.timeZone?.length ?? 0) <= 64 &&
    (r.currency?.length ?? 0) <= 10 &&
    r.legs.every((leg) => leg.id.length <= 200 && short(leg.origin) && short(leg.destination)),
  TOO_LONG,
);
const MatrixSchema = MatrixRequestSchema.refine((r) => r.points.every(short), TOO_LONG);

const sameWaypoint = (a: Waypoint, b: Waypoint) =>
  a.placeId === b.placeId &&
  a.address === b.address &&
  a.location?.lat === b.location?.lat &&
  a.location?.lng === b.location?.lng;

/** Consecutive legs that continue one another, so that a day costs one request per mode. */
function chains(legs: LegsRequest['legs']): { start: number; legs: LegsRequest['legs'] }[] {
  const runs: { start: number; legs: LegsRequest['legs'] }[] = [];
  legs.forEach((leg, i) => {
    const run = runs.at(-1);
    const previous = run?.legs.at(-1);
    if (run && previous && sameWaypoint(previous.destination, leg.origin)) run.legs.push(leg);
    else runs.push({ start: i, legs: [leg] });
  });
  return runs;
}

async function requestedLegs(
  deps: AppDeps,
  body: LegsRequest,
  signal: AbortSignal,
): Promise<TransportOption[][]> {
  const { legs, modes, date, timeZone, currency, travelers, lang } = body;
  const departures = legs.map((leg) =>
    date && timeZone ? toInstant(date, leg.departureTime ?? DEFAULT_DEPARTURE, timeZone) : undefined,
  );

  const routed = await mapLimit(
    chains(legs),
    3,
    (run) => {
      const [first] = run.legs;
      if (!first) return Promise.resolve([]);
      return computeLegChain(deps.routing, {
        modes,
        currency,
        travelers,
        languageCode: lang,
        signal,
        points: [first.origin, ...run.legs.map((leg) => leg.destination)],
        departureTime: departures[run.start],
        // only timetables care when each single leg starts
        ...(modes.includes('transit')
          ? { departureTimes: departures.slice(run.start, run.start + run.legs.length) }
          : {}),
      });
    },
    signal,
  );
  return routed.flat();
}

/** Upstream computations a legs request asks for: each chain once per mode, transit leg by leg. */
function legsWork({ legs, modes }: LegsRequest): number {
  const wanted = new Set(modes);
  const transit = wanted.delete('transit') ? legs.length : 0;
  return chains(legs).length * wanted.size + transit;
}

/** Units a minute: never less than two of the largest matrices. */
const workPerMinute = (requestsPerMinute: number) => Math.max(1250, requestsPerMinute * 40);

export function routesRoutes(deps: AppDeps): Hono {
  const app = new Hono();
  // The request limit counts requests, but routing is billed by what each one asks for (a 25-point
  // matrix is 625 elements), so that is counted as well.
  const work = workLimit({ limit: workPerMinute(deps.env.rateLimitPerMinute) });

  app.use('/routes/*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
  });

  app.post('/routes/legs', jsonBody(LegsSchema), async (c) => {
    const body = c.req.valid('json');
    const refused = work(c, legsWork(body));
    if (refused) return refused;
    const options = await requestedLegs(deps, body, c.req.raw.signal);
    // a service's name or credit line over nothing but estimates would pass them off as its figures
    const all = options.flat();
    const measured = all.some((option) => option.source !== 'estimate');
    return jsonReply(c, LegsResponseSchema, {
      legs: body.legs.map((leg, i) => ({ id: leg.id, options: options[i] ?? [] })),
      provider: all.length > 0 && !measured ? 'estimate' : deps.routing.id,
      attribution: measured ? deps.routing.attribution?.() : undefined,
    });
  });

  app.post('/routes/matrix', jsonBody(MatrixSchema), async (c) => {
    const { points, mode } = c.req.valid('json');
    const refused = work(c, points.length ** 2);
    if (refused) return refused;
    const matrix = await deps.routing.computeMatrix({ points, mode, signal: c.req.raw.signal });
    // estimates must not go out under the name of a service that measures
    return jsonReply(c, MatrixResponseSchema, { ...matrix, provider: matrix.provider ?? deps.routing.id });
  });

  return app;
}
