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

export function routesRoutes(deps: AppDeps): Hono {
  const app = new Hono();

  app.use('/routes/*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
  });

  app.post('/routes/legs', jsonBody(LegsRequestSchema), async (c) => {
    const body = c.req.valid('json');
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

  app.post('/routes/matrix', jsonBody(MatrixRequestSchema), async (c) => {
    const { points, mode } = c.req.valid('json');
    const matrix = await deps.routing.computeMatrix({ points, mode, signal: c.req.raw.signal });
    // estimates must not go out under the name of a service that measures
    return jsonReply(c, MatrixResponseSchema, { ...matrix, provider: matrix.provider ?? deps.routing.id });
  });

  return app;
}
