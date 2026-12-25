/**
 * Live check of the routing and weather providers. The keyless services are always checked, Google only
 * with `GOOGLE_MAPS_API_KEY` (billed: three route requests, a matrix and a few weather calls). A service
 * that cannot be reached is skipped; one that answers wrongly fails the run.
 *
 *   node --env-file-if-exists=.env scripts/smoke/routing-weather.ts
 */
import { z } from 'zod';
import { addDays } from '../../shared/engine/time.ts';
import type { TravelMode } from '../../shared/schemas.ts';
import { loadEnv } from '../../server/env.ts';
import { createMemoryCache } from '../../server/lib/cache.ts';
import { AppError } from '../../server/lib/errors.ts';
import { buildUserAgent, createHttp } from '../../server/lib/http.ts';
import { createLogger } from '../../server/lib/logger.ts';
import type { ProviderContext } from '../../server/providers/context.ts';
import { createGoogleRouting } from '../../server/providers/routing/google.ts';
import { createOsrmRouting } from '../../server/providers/routing/osrm.ts';
import { createValhallaRouting } from '../../server/providers/routing/valhalla.ts';
import { createGoogleWeather } from '../../server/providers/weather/google.ts';
import { createOpenMeteoWeather } from '../../server/providers/weather/openMeteo.ts';
import type { RoutingProvider, WeatherProvider } from '../../server/types.ts';

const env = loadEnv();
const logger = createLogger({ level: 'warn' });
const userAgent = buildUserAgent(env);
const ctx: ProviderContext = {
  env,
  logger,
  cache: createMemoryCache(),
  http: createHttp({ userAgent, logger }),
  now: () => new Date(),
};

// Colosseum, Pantheon, Vatican Museums: the second walk is long enough to be worth a tram
const rome = { lat: 41.8902, lng: 12.4922 };
const points = [rome, { lat: 41.8986, lng: 12.4769 }, { lat: 41.9065, lng: 12.4536 }].map((location) => ({
  location,
}));
const today = new Date().toISOString().slice(0, 10);
let failed = false;

function ensure(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

function explain(err: unknown): string {
  if (!(err instanceof AppError)) return err instanceof Error ? err.message : String(err);
  const shape = err.cause instanceof z.ZodError ? `\n${z.prettifyError(err.cause)}` : '';
  return `${err.code}: ${err.message} ${JSON.stringify(err.details ?? {})}${shape}`;
}

/** Any HTTP answer at all counts as reachable. */
async function reachable(origin: string): Promise<boolean> {
  try {
    await fetch(origin, {
      method: 'HEAD',
      headers: { 'User-Agent': userAgent },
      signal: AbortSignal.timeout(8_000),
    });
    return true;
  } catch {
    return false;
  }
}

async function check(name: string, origin: string, run: () => Promise<string>): Promise<void> {
  if (!(await reachable(origin))) {
    console.log(`SKIP ${name}: ${new URL(origin).host} cannot be reached from here`);
    return;
  }
  try {
    console.log(`ok   ${name}: ${await run()}`);
  } catch (err) {
    failed = true;
    console.log(`FAIL ${name}: ${explain(err)}`);
  }
}

async function routes(provider: RoutingProvider, modes: TravelMode[]): Promise<string> {
  const legs = (await provider.computeChain?.({ points, modes, currency: 'EUR', travelers: 2 })) ?? [];
  ensure(legs.length === points.length - 1, `expected 2 legs, got ${legs.length}`);
  for (const mode of modes.filter((m) => m !== 'transit')) {
    for (const leg of legs) {
      const option = leg.find((o) => o.mode === mode);
      ensure(option?.durationMinutes && option.distanceMeters && option.polyline, `no full ${mode} leg`);
    }
  }
  if (modes.includes('transit')) {
    ensure(
      legs[1]?.some((o) => o.mode === 'transit'),
      'no public transport for the long walk',
    );
  }
  const matrix = await provider.computeMatrix({ points, mode: 'walk' });
  ensure(matrix.durationsMinutes[0]?.[1], 'empty matrix');
  return legs
    .map((leg) => leg.map((o) => `${o.label} ${o.durationMinutes} min ${o.distanceMeters} m`).join(', '))
    .join(' | ');
}

async function forecast(provider: WeatherProvider, start: string, end: string, days: number) {
  const found = await provider.getDaily({ location: rome, start, end, hourly: true });
  ensure(found.length === days, `expected ${days} days, got ${found.length}`);
  ensure(
    found.every((day) => day.sunrise && day.sunset),
    'sunrise or sunset missing',
  );
  return found.map((day) => `${day.date} ${day.kind} ${day.summary} (${day.hourly?.length ?? 0} h)`);
}

await check('OSRM', env.osrmUrl ?? 'https://routing.openstreetmap.de', () =>
  routes(createOsrmRouting(ctx), ['walk', 'bicycle', 'drive']),
);
await check('Valhalla', env.valhallaUrl ?? 'https://valhalla1.openstreetmap.de', () =>
  routes(createValhallaRouting(ctx), ['walk', 'bicycle', 'drive']),
);

const meteoPrefix = env.openMeteoApiKey ? 'customer-' : '';
await check('Open-Meteo', `https://${meteoPrefix}api.open-meteo.com`, async () => {
  const provider = createOpenMeteoWeather(ctx);
  const near = await forecast(provider, today, addDays(today, 2), 3);
  const past = await forecast(provider, addDays(today, -30), addDays(today, -30), 1);
  const far = await forecast(provider, addDays(today, 60), addDays(today, 60), 1);
  return [...past, ...near, ...far].join(' | ');
});

if (env.googleMapsServerKey) {
  await check('Google Routes', 'https://routes.googleapis.com', () =>
    routes(createGoogleRouting(ctx), ['walk', 'transit', 'drive']),
  );
  await check('Google Weather', 'https://weather.googleapis.com', async () => {
    // without a stand-in for typical weather, every day has to come from Google
    const provider = createGoogleWeather(ctx, () => Promise.resolve([]));
    return (await forecast(provider, addDays(today, 1), addDays(today, 3), 3)).join(' | ');
  });
} else {
  console.log('SKIP Google Routes and Weather: GOOGLE_MAPS_API_KEY is not set');
}

process.exitCode = failed ? 1 : 0;
