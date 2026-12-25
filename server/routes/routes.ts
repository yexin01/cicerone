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
import type { TransportOption } from '../../shared/schemas.ts';
import { mapLimit } from '../lib/concurrency.ts';
import { AppError, throwIfAborted } from '../lib/errors.ts';
import { computeLegChain } from '../lib/routing.ts';
import { jsonBody, jsonReply } from '../lib/validate.ts';
import type { AppDeps } from '../types.ts';

/** Milliseconds the zone is ahead of UTC at `instant`. Throws `RangeError` for an unknown zone. */
function zoneOffset(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const wall = Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute'),
    part('second'),
  );
  return wall - Math.floor(instant / 1000) * 1000;
}

/** The UTC instant of a local date and time in an IANA zone. */
function toInstant(date: string, time: string, timeZone: string): string {
  const wall = Date.parse(`${date}T${time}:00Z`);
  try {
    // the second pass corrects guesses that land on the other side of a DST change
    const guess = wall - zoneOffset(wall, timeZone);
    return new Date(wall - zoneOffset(guess, timeZone)).toISOString();
  } catch (err) {
    throw new AppError('bad_request', 'Unknown date or time zone.', { cause: err });
  }
}

const sameWaypoint = (a: Waypoint, b: Waypoint) =>
  a.placeId === b.placeId &&
  a.address === b.address &&
  a.location?.lat === b.location?.lat &&
  a.location?.lng === b.location?.lng;

async function requestedLegs(
  deps: AppDeps,
  body: LegsRequest,
  signal: AbortSignal,
): Promise<TransportOption[][]> {
  const { legs, modes, date, timeZone, currency, travelers, lang } = body;
  const shared = { modes, currency, travelers, languageCode: lang, signal };
  const departure = (time: string | undefined) =>
    date && time && timeZone ? toInstant(date, time, timeZone) : undefined;
  const departures = legs.map((leg) => departure(leg.departureTime));

  const isChain = legs.every((leg, i) => {
    const previous = legs[i - 1];
    return !previous || sameWaypoint(previous.destination, leg.origin);
  });
  const [first] = legs;
  if (isChain && first) {
    return computeLegChain(deps.routing, {
      ...shared,
      departureTime: departures[0],
      points: [first.origin, ...legs.map((leg) => leg.destination)],
    });
  }
  return mapLimit(
    legs,
    3,
    async ({ origin, destination }, i) => {
      try {
        return await deps.routing.computeLeg({
          ...shared,
          origin,
          destination,
          departureTime: departures[i],
        });
      } catch {
        throwIfAborted(signal);
        return [];
      }
    },
    signal,
  );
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
    return jsonReply(c, LegsResponseSchema, {
      legs: body.legs.map((leg, i) => ({ id: leg.id, options: options[i] ?? [] })),
      provider: deps.routing.id,
      attribution: deps.routing.attribution?.(),
    });
  });

  app.post('/routes/matrix', jsonBody(MatrixRequestSchema), async (c) => {
    const { points, mode } = c.req.valid('json');
    const matrix = await deps.routing.computeMatrix({ points, mode, signal: c.req.raw.signal });
    return jsonReply(c, MatrixResponseSchema, { ...matrix, provider: deps.routing.id });
  });

  return app;
}
