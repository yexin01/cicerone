/**
 * Google Routes API. Walking, cycling and driving are routed once per mode for a whole day, with the
 * stops as intermediates. Transit allows no intermediates, so it is asked leg by leg, and only where the
 * walk is long. Field masks stay within the Essentials SKU and, in EEA mode, within what may be shown
 * with a Google map (no steps). Answers are only ever held in memory for a few minutes.
 */
import { z } from 'zod';
import { estimateTravel, haversineMeters } from '../../../shared/engine/geo.ts';
import { addDays, dayOfWeek } from '../../../shared/engine/time.ts';
import type { LatLng, TransportOption, TravelMode } from '../../../shared/schemas.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { AppError, throwIfAborted } from '../../lib/errors.ts';
import type { ChainQuery, MatrixQuery, MatrixResult, RoutePoint } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { isOutage, upstreamStatus } from '../upstream.ts';
import {
  forEachMode,
  MODE_LABELS,
  minutesUp,
  routableRuns,
  routeRun,
  taxiFrom,
  type ChainedProvider,
  type LegAnswer,
} from './common.ts';

const ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const MATRIX_URL = 'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix';

const DAY_FIELDS = 'routes.legs.distanceMeters,routes.legs.duration,routes.legs.polyline.encodedPolyline';
const TRANSIT_FIELDS =
  'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.travelAdvisory.transitFare';
// only outside the EEA: there, step content may not be shown with a Google map
const STEP_FIELDS = [
  'travelMode',
  'transitDetails.stopCount',
  'transitDetails.transitLine.name',
  'transitDetails.transitLine.nameShort',
  'transitDetails.transitLine.vehicle.type',
  'transitDetails.transitLine.agencies.name',
]
  .map((field) => `routes.legs.steps.${field}`)
  .join(',');
const MATRIX_FIELDS = 'originIndex,destinationIndex,status,condition,distanceMeters,duration';

/** Origin, destination and ten intermediates: eleven or more are billed as the Pro SKU. */
const MAX_DAY_POINTS = 12;
const LONG_WALK_MINUTES = 15;
const MAX_MATRIX_ELEMENTS = 625;
const MAX_TRANSIT_MATRIX_ELEMENTS = 100;
const CACHE_SECONDS = 300;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
// timetables reach from 7 days back to 100 days ahead; stay a day inside both ends
const TRANSIT_PAST_MS = 6 * DAY_MS;
const TRANSIT_FUTURE_MS = 99 * DAY_MS;
/** A generic fare in euros, per car of four. Only ever shown as a rough estimate. */
const TAXI = { base: 3.5, perKm: 1.3, perMinute: 0.25, seats: 4 };

const GOOGLE_MODES: Record<TravelMode, string> = {
  walk: 'WALK',
  drive: 'DRIVE',
  bicycle: 'BICYCLE',
  transit: 'TRANSIT',
};

const VEHICLES: Record<string, string> = {
  BUS: 'Bus',
  INTERCITY_BUS: 'Bus',
  TROLLEYBUS: 'Trolleybus',
  SUBWAY: 'Metro',
  METRO_RAIL: 'Metro',
  TRAM: 'Tram',
  COMMUTER_TRAIN: 'Train',
  HEAVY_RAIL: 'Train',
  HIGH_SPEED_TRAIN: 'Train',
  LONG_DISTANCE_TRAIN: 'Train',
  RAIL: 'Train',
  MONORAIL: 'Monorail',
  FERRY: 'Ferry',
  FUNICULAR: 'Funicular',
  CABLE_CAR: 'Cable car',
  GONDOLA_LIFT: 'Gondola',
  SHARE_TAXI: 'Shared taxi',
};

/* Responses. Proto JSON omits zero values, hence the optional numbers. */
const Duration = z
  .string()
  .regex(/^\d+(\.\d+)?s$/)
  .transform((value) => Number(value.slice(0, -1)));
const Polyline = z.object({ encodedPolyline: z.string().optional() });
const Leg = z.object({
  distanceMeters: z.number().optional(),
  duration: Duration.optional(),
  polyline: Polyline.optional(),
});
const DayResponse = z.object({ routes: z.array(z.object({ legs: z.array(Leg).optional() })).optional() });
const Line = z.object({
  name: z.string().optional(),
  nameShort: z.string().optional(),
  vehicle: z.object({ type: z.string().optional() }).optional(),
  agencies: z.array(z.object({ name: z.string().optional() })).optional(),
});
const Step = z.object({
  travelMode: z.string().optional(),
  transitDetails: z.object({ stopCount: z.number().optional(), transitLine: Line.optional() }).optional(),
});
const TransitResponse = z.object({
  routes: z
    .array(
      Leg.extend({
        travelAdvisory: z
          .object({
            transitFare: z
              .object({
                currencyCode: z.string(),
                units: z.union([z.string(), z.number()]).optional(),
                nanos: z.number().optional(),
              })
              .optional(),
          })
          .optional(),
        legs: z.array(z.object({ steps: z.array(Step).optional() })).optional(),
      }),
    )
    .optional(),
});
const MatrixResponse = z.array(
  z.object({
    originIndex: z.number().optional(),
    destinationIndex: z.number().optional(),
    status: z.object({ code: z.number().optional() }).optional(),
    condition: z.string().optional(),
    distanceMeters: z.number().optional(),
    duration: Duration.optional(),
  }),
);
const ErrorBody = z.object({
  error: z.object({
    code: z.number().optional(),
    message: z.string().optional(),
    details: z.array(z.object({ reason: z.string().optional() })).optional(),
  }),
});

type DayMode = Exclude<TravelMode, 'transit'>;
type Waypoint = { placeId: string } | { address: string } | { location: { latLng: object } };

interface RoutedLeg {
  seconds: number;
  meters: number;
  polyline?: string;
}

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (parsed.success) return parsed.data;
  throw new AppError('upstream_error', 'The route service sent an unreadable answer.', {
    cause: parsed.error,
  });
}

/** The error a 400 or 404 body describes. The upstream message is only inspected, never passed on. */
function refusal(data: unknown): AppError | null {
  // the matrix method is a stream, so its errors arrive wrapped in an array
  const parsed = ErrorBody.safeParse(Array.isArray(data) ? data[0] : data);
  if (!parsed.success) return null;
  const { code = 400, message = '', details = [] } = parsed.data.error;
  // a bad key or a disabled API also answers 400, but then it is the whole service that is unusable
  const unusable =
    /api[ _-]?key|billing|disabled|permission/i.test(message) ||
    details.some((d) => /API_KEY|BILLING|SERVICE_DISABLED|SERVICE_BLOCKED/.test(d.reason ?? ''));
  return new AppError('upstream_error', 'The route service refused the request.', {
    details: { upstreamStatus: unusable ? 403 : code, service: 'google.routes' },
  });
}

const isRefused = (err: unknown) => [400, 404].includes(upstreamStatus(err) ?? 0);

/** Ids of other providers ("osm:node/1", demo ids) would make Google refuse the whole request. */
function placeIdOf(point: RoutePoint): string | undefined {
  const id = point.placeId?.replace(/^places\//, '');
  return id && /^[A-Za-z0-9_-]+$/.test(id) && !id.startsWith('mock') ? id : undefined;
}

function waypoint(point: RoutePoint, useIds = true): Waypoint | null {
  const placeId = placeIdOf(point);
  if (placeId && (useIds || !point.location)) return { placeId };
  if (point.location) {
    const { lat, lng } = point.location;
    return { location: { latLng: { latitude: lat, longitude: lng } } };
  }
  return point.address ? { address: point.address } : null;
}

const isUsable = (point: RoutePoint) => waypoint(point) !== null;

/** Sends with place ids; a refused request is repeated with coordinates, in case an id is stale. */
async function withWaypoints<T>(
  points: readonly RoutePoint[],
  send: (waypoints: Waypoint[]) => Promise<T>,
): Promise<T> {
  try {
    return await send(points.map((p) => waypoint(p) as Waypoint));
  } catch (err) {
    if (!isRefused(err) || !points.some((p) => p.location && placeIdOf(p))) throw err;
    return send(points.map((p) => waypoint(p, false) as Waypoint));
  }
}

/**
 * When to ask transit for. Without a time that is a weekday mid-morning (by solar time, which is close
 * enough), and dates outside the timetable window move by whole weeks. Both count as "typical".
 */
export function transitDeparture(
  requested: string | undefined,
  near: LatLng | undefined,
  now: Date,
): { time: string; typical: boolean } {
  let instant = requested ? Date.parse(requested) : Number.NaN;
  if (Number.isNaN(instant)) {
    const offset = Math.round((near?.lng ?? 0) / 15) * 3_600_000;
    let date = new Date(now.getTime() + offset).toISOString().slice(0, 10);
    do date = addDays(date, 1);
    while (dayOfWeek(date) === 0 || dayOfWeek(date) === 6);
    return { time: new Date(Date.parse(`${date}T10:00:00Z`) - offset).toISOString(), typical: true };
  }
  const earliest = now.getTime() - TRANSIT_PAST_MS;
  const latest = now.getTime() + TRANSIT_FUTURE_MS;
  const typical = instant < earliest || instant > latest;
  if (instant > latest) instant -= Math.ceil((instant - latest) / WEEK_MS) * WEEK_MS;
  if (instant < earliest) instant += Math.ceil((earliest - instant) / WEEK_MS) * WEEK_MS;
  return { time: new Date(instant).toISOString(), typical };
}

function lineName(line: z.infer<typeof Line> | undefined): string {
  const name = line?.nameShort ?? line?.name;
  const kind = VEHICLES[line?.vehicle?.type ?? ''];
  if (!name) return kind ?? 'Public transport';
  // "Metro B" already says what it is
  const full = line?.name ?? '';
  if (kind && full.toLowerCase().startsWith(kind.toLowerCase())) return full;
  return kind ? `${kind} ${name}` : name;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** Label and details of a transit route from its steps. */
function describeRide(steps: z.infer<typeof Step>[]) {
  const rides = steps.flatMap((step) => (step.transitDetails ? [step.transitDetails] : []));
  if (rides.length === 0) {
    return { walkOnly: true, label: 'Walk only', details: ['No public transport needed'] };
  }
  const lines = rides.map((ride) => lineName(ride.transitLine));
  const stops = rides.reduce((sum, ride) => sum + (ride.stopCount ?? 0), 0);
  const agencies = new Set(
    rides.flatMap((ride) => ride.transitLine?.agencies?.flatMap((a) => a.name ?? []) ?? []),
  );
  return {
    walkOnly: false,
    label: lines.length > 2 ? `${lines[0]} + ${lines.length - 1} more` : lines.join(' + '),
    details: [
      lines.join(' → '),
      ...(stops > 0 ? [count(stops, 'stop')] : []),
      ...(lines.length > 1 ? [count(lines.length - 1, 'change')] : []),
      // transit operators have to be named with their timetable data
      ...(agencies.size > 0 ? [[...agencies].join(', ')] : []),
    ],
  };
}

function dayOption(mode: DayMode, leg: RoutedLeg): TransportOption {
  return {
    id: mode,
    mode,
    label: MODE_LABELS[mode],
    durationMinutes: minutesUp(leg.seconds),
    distanceMeters: Math.round(leg.meters),
    ...(mode === 'drive' ? {} : { cost: 0 }),
    ...(leg.polyline ? { polyline: leg.polyline } : {}),
    source: 'google',
  };
}

function taxiOption(
  drive: TransportOption,
  { currency, travelers = 1 }: { currency?: string; travelers?: number },
): TransportOption | null {
  const taxi = taxiFrom(drive);
  if (!taxi?.distanceMeters) return null;
  const perCar =
    TAXI.base + (TAXI.perKm * taxi.distanceMeters) / 1000 + TAXI.perMinute * taxi.durationMinutes;
  // the formula is in euros; converting it would be a guess on top of a guess
  const cost =
    currency?.toUpperCase() === 'EUR' ? Math.round(perCar * Math.ceil(travelers / TAXI.seats)) : undefined;
  return cost === undefined ? taxi : { ...taxi, cost, summary: 'Fare is a rough estimate' };
}

export function createGoogleRouting(ctx: ProviderContext): ChainedProvider {
  function post(url: string, fields: string, body: object, signal?: AbortSignal): Promise<unknown> {
    return ctx.cache.wrap(`google-routes:${JSON.stringify([url, fields, body])}`, CACHE_SECONDS, async () => {
      const data = await ctx.http.fetchJson<unknown>(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': ctx.env.googleMapsServerKey ?? '',
          'X-Goog-FieldMask': fields,
        },
        body: JSON.stringify(body),
        signal,
        label: 'google.routes',
        timeoutMs: 10_000,
        retries: 1,
        okStatuses: [400, 404],
      });
      const error = refusal(data);
      if (error) throw error;
      return data;
    });
  }

  /** The legs of one request, or `null` when there is no route for this run. */
  async function requestDay(
    run: readonly RoutePoint[],
    mode: DayMode,
    signal: AbortSignal | undefined,
  ): Promise<(RoutedLeg | undefined)[] | null> {
    try {
      const data = await withWaypoints(run, ([origin, ...rest]) => {
        const destination = rest.pop();
        const body = {
          origin,
          destination,
          ...(rest.length > 0 ? { intermediates: rest } : {}),
          travelMode: GOOGLE_MODES[mode],
          polylineQuality: 'OVERVIEW',
          // live traffic is the Pro SKU, and a whole day has no single departure time
          ...(mode === 'drive' ? { routingPreference: 'TRAFFIC_UNAWARE' } : {}),
        };
        return post(ROUTES_URL, DAY_FIELDS, body, signal);
      });
      const legs = parse(DayResponse, data).routes?.[0]?.legs;
      if (legs?.length !== run.length - 1) return null;
      return legs.map((leg) => ({
        seconds: leg.duration ?? 0,
        meters: leg.distanceMeters ?? 0,
        polyline: leg.polyline?.encodedPolyline,
      }));
    } catch (err) {
      // a refused request may be one unusable stop: let the caller narrow it down. Between two of
      // them that says nothing about the way
      if (isRefused(err)) return run.length > 2 ? null : [undefined];
      throw err;
    }
  }

  async function routeDay(points: readonly RoutePoint[], mode: DayMode, signal: AbortSignal | undefined) {
    const legs = new Array<RoutedLeg | null | undefined>(Math.max(0, points.length - 1));
    await Promise.all(
      routableRuns(points, isUsable, MAX_DAY_POINTS).map(async ({ start, points: run }) => {
        const found = await routeRun(run, (part) => requestDay(part, mode, signal));
        found.forEach((leg, i) => (legs[start + i] = leg));
      }),
    );
    return legs;
  }

  /** `null` when there is no connection, `undefined` when Google would not say. */
  async function transitLeg(
    pair: readonly RoutePoint[],
    departure: { time: string; typical: boolean },
    q: ChainQuery,
  ): Promise<TransportOption | null | undefined> {
    const eea = ctx.env.googleMapsEea;
    let data: unknown;
    try {
      data = await withWaypoints(pair, ([origin, destination]) =>
        post(
          ROUTES_URL,
          eea ? TRANSIT_FIELDS : `${TRANSIT_FIELDS},${STEP_FIELDS}`,
          {
            origin,
            destination,
            travelMode: GOOGLE_MODES.transit,
            departureTime: departure.time,
            languageCode: q.languageCode ?? 'en',
          },
          q.signal,
        ),
      );
    } catch (err) {
      if (isRefused(err)) return undefined;
      throw err;
    }
    const route = parse(TransitResponse, data).routes?.[0];
    if (route?.duration === undefined) return null;

    const steps = eea ? [] : (route.legs?.flatMap((leg) => leg.steps ?? []) ?? []);
    const ride = steps.length > 0 ? describeRide(steps) : undefined;
    const fare = route.travelAdvisory?.transitFare;
    let cost: number | undefined;
    if (ride?.walkOnly) cost = 0;
    else if (fare && fare.currencyCode.toUpperCase() === q.currency?.toUpperCase()) {
      const each = Number(fare.units ?? 0) + (fare.nanos ?? 0) / 1e9;
      cost = Math.round(each * (q.travelers ?? 1) * 100) / 100;
    }
    const details = [...(ride?.details ?? []), ...(departure.typical ? ['typical times'] : [])];
    const summary = details.join(' · ');

    return {
      id: 'transit',
      mode: 'transit',
      label: ride?.label ?? MODE_LABELS.transit,
      durationMinutes: minutesUp(route.duration),
      distanceMeters: Math.round(route.distanceMeters ?? 0),
      ...(cost === undefined ? {} : { cost }),
      ...(summary ? { summary: summary.charAt(0).toUpperCase() + summary.slice(1) } : {}),
      ...(route.polyline?.encodedPolyline ? { polyline: route.polyline.encodedPolyline } : {}),
      source: 'google',
    };
  }

  /** Transit for the legs that are too long to walk; `walked` holds Google's walking legs, if asked. */
  async function transitLegs(q: ChainQuery, walked: (RoutedLeg | null | undefined)[] | undefined) {
    const found = new Array<TransportOption | null | undefined>(Math.max(0, q.points.length - 1));
    const candidates = q.points.slice(1).flatMap((destination, i) => {
      const origin = q.points[i] as RoutePoint;
      if (!isUsable(origin) || !isUsable(destination)) return [];
      const walk = walked?.[i];
      let minutes = walk ? minutesUp(walk.seconds) : undefined;
      if (minutes === undefined && origin.location && destination.location) {
        const meters = haversineMeters(origin.location, destination.location);
        minutes = estimateTravel('walk', meters).durationMinutes;
      }
      return minutes === undefined || minutes > LONG_WALK_MINUTES ? [{ i, origin, destination }] : [];
    });

    let answered = false;
    let down = false;
    let failure: unknown;
    await mapLimit(
      candidates,
      4,
      async ({ i, origin, destination }) => {
        // no point in trying the rest against a service that is not there
        if (down) return;
        const departure = transitDeparture(
          q.departureTimes?.[i] ?? q.departureTime,
          origin.location ?? destination.location,
          ctx.now(),
        );
        try {
          found[i] = await transitLeg([origin, destination], departure, q);
          answered = true;
        } catch (err) {
          throwIfAborted(q.signal);
          failure = err;
          down ||= isOutage(err);
        }
      },
      q.signal,
    );
    return { found, failure: answered ? undefined : failure };
  }

  async function routeLegs(q: ChainQuery): Promise<LegAnswer[]> {
    throwIfAborted(q.signal);
    const modes = [...new Set(q.modes)];
    const dayModes = modes.filter((mode): mode is DayMode => mode !== 'transit');
    const routed = new Map<DayMode, (RoutedLeg | null | undefined)[]>();
    // fails only if every mode failed, and then transit is not attempted either
    await forEachMode(dayModes, async (mode) => {
      routed.set(mode, await routeDay(q.points, mode, q.signal));
    });
    throwIfAborted(q.signal);

    const transit = modes.includes('transit') ? await transitLegs(q, routed.get('walk')) : undefined;
    if (transit?.failure !== undefined && dayModes.length === 0) throw transit.failure as Error;

    return Array.from({ length: Math.max(0, q.points.length - 1) }, (_, i) => ({
      options: modes.flatMap((mode) => {
        if (mode === 'transit') return transit?.found[i] ?? [];
        const leg = routed.get(mode)?.[i];
        if (!leg) return [];
        const option = dayOption(mode, leg);
        const taxi = mode === 'drive' ? taxiOption(option, q) : null;
        return taxi ? [option, taxi] : [option];
      }),
      // whole countries have no walking or driving routes, so only next to another way does it mean
      // anything that there is none
      unreachable: modes.filter(
        (mode) =>
          (mode === 'transit' && transit?.found[i] === null) ||
          (mode === 'drive' && routed.get(mode)?.[i] === null && Boolean(routed.get('walk')?.[i])),
      ),
    }));
  }

  async function computeMatrix(q: MatrixQuery): Promise<MatrixResult> {
    const blank = () => q.points.map((_, i) => q.points.map((_, j): number | null => (i === j ? 0 : null)));
    const durationsMinutes = blank();
    const distancesMeters = blank();
    const result = { durationsMinutes, distancesMeters };

    // billed per element and capped by the API; larger questions are left to the next provider
    const limit = q.mode === 'transit' ? MAX_TRANSIT_MATRIX_ELEMENTS : MAX_MATRIX_ELEMENTS;
    const used = q.points.flatMap((point, index) => (isUsable(point) ? [{ point, index }] : []));
    if (used.length < 2 || used.length ** 2 > limit) return result;

    const departureTime =
      q.mode === 'transit' ? transitDeparture(undefined, used[0]?.point.location, ctx.now()).time : undefined;
    let data: unknown;
    try {
      data = await withWaypoints(
        used.map((u) => u.point),
        (waypoints) => {
          const stops = waypoints.map((w) => ({ waypoint: w }));
          const body = {
            origins: stops,
            destinations: stops,
            travelMode: GOOGLE_MODES[q.mode],
            ...(q.mode === 'drive' ? { routingPreference: 'TRAFFIC_UNAWARE' } : {}),
            ...(departureTime ? { departureTime } : {}),
          };
          return post(MATRIX_URL, MATRIX_FIELDS, body, q.signal);
        },
      );
    } catch (err) {
      if (isRefused(err)) return result;
      throw err;
    }

    for (const element of parse(MatrixResponse, data)) {
      const from = used[element.originIndex ?? 0]?.index;
      const to = used[element.destinationIndex ?? 0]?.index;
      if (from === undefined || to === undefined || from === to) continue;
      if (element.status?.code || element.condition !== 'ROUTE_EXISTS') continue;
      const durations = durationsMinutes[from];
      const distances = distancesMeters[from];
      if (durations) durations[to] = minutesUp(element.duration ?? 0);
      if (distances) distances[to] = Math.round(element.distanceMeters ?? 0);
    }
    return result;
  }

  return {
    id: 'google',
    jointModes: true,
    async computeLeg(q) {
      const { origin, destination, ...rest } = q;
      const [leg] = await routeLegs({ ...rest, points: [origin, destination] });
      return leg?.options ?? [];
    },
    computeChain: async (q) => (await routeLegs(q)).map((leg) => leg.options),
    routeLegs,
    computeMatrix,
    attribution: () =>
      `Powered by Google, ©${ctx.now().getUTCFullYear()} Google · Walking and cycling routes are in beta and may miss sidewalks or paths`,
  };
}
