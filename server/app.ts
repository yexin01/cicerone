/**
 * The API. `createApp(deps)` for tests; the default export is the live app used by the Vite dev
 * server, the Vercel function and the standalone server.
 */
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { secureHeaders } from 'hono/secure-headers';
import { createAuth } from './auth.ts';
import { buildDeps, publicConfig } from './deps.ts';
import { isGoogleMode, loadEnv } from './env.ts';
import { AppError, errorResponse, toAppError } from './lib/errors.ts';
import { COSTLY_WINDOW_MS, rateLimit } from './lib/rateLimit.ts';
import { briefRoutes } from './routes/brief.ts';
import { chatRoutes } from './routes/chat.ts';
import { configRoutes } from './routes/config.ts';
import { importRoutes } from './routes/import.ts';
import { placesRoutes } from './routes/places.ts';
import { profileRoutes } from './routes/profile.ts';
import { routesRoutes } from './routes/routes.ts';
import { tripsRoutes } from './routes/trips.ts';
import { weatherRoutes } from './routes/weather.ts';
import type { AppDeps, AuthEnv } from './types.ts';

// Vercel rejects request bodies over 4.5 MB before the function runs; stay below it.
const MAX_BODY_BYTES = 4 * 1024 * 1024;

const LLM_PATHS = ['/trips/*', '/chat', '/import/*', '/destination/*', '/inspire', '/profile/*'];
/**
 * What a single request can make expensive is counted over ten minutes as well: the limit per minute has
 * to let a page ask for several things at once. `share` is of the requests allowed in a minute.
 */
const COSTLY = [
  // One plan is a dozen model calls and a lookup for every stop, and takes minutes to make.
  { keyPrefix: 'plan', paths: ['/trips/generate', '/trips/refine'], share: 1 / 2 },
  // Every step of a reply reads the trip, the conversation and all that was looked up again.
  { keyPrefix: 'chat', paths: ['/chat'], share: 2 },
  // The model watches videos and reads files and pages, and nobody knows beforehand how long they are.
  { keyPrefix: 'import', paths: ['/import/*'], share: 1 },
  // Every briefing pays for a web search.
  { keyPrefix: 'brief', paths: ['/destination/*'], share: 1 },
  // Google bills each of these. A long trip with much to mend asks for the hours of every stop.
  { keyPrefix: 'places', paths: ['/places/search', '/places/details'], share: 10 },
];
const DATA_PATHS = ['/places/*', '/routes/*', '/weather', '/fx'];
// Lookups billed by Google Maps Platform. Photos are left out: an <img> cannot send a token.
const PAID_DATA_PATHS = [
  '/places/autocomplete',
  '/places/search',
  '/places/details',
  '/routes/*',
  '/weather',
];

const ROUTE_GROUPS = [
  configRoutes,
  tripsRoutes,
  chatRoutes,
  placesRoutes,
  routesRoutes,
  weatherRoutes,
  importRoutes,
  briefRoutes,
  profileRoutes,
];

/*
 * Any website can make a visitor's browser send a GET (an <img> is enough) and so spend the owner's
 * money from many addresses. The app is served from its own origin and sends no CORS headers, so
 * nothing legitimate asks from another site. Clients without this header are not browsers.
 */
const ownSiteOnly = createMiddleware<AuthEnv>(async (c, next) => {
  if (c.req.header('sec-fetch-site') === 'cross-site') {
    const refusal = new AppError('bad_request', 'Requests from other websites are not accepted.', {
      status: 403,
    });
    return errorResponse(c, refusal);
  }
  await next();
});

export function createApp(deps: AppDeps) {
  const app = new Hono<AuthEnv>().basePath('/api');
  const auth = createAuth(deps.env);

  app.use('*', secureHeaders());
  app.use('*', async (c, next) => {
    const started = performance.now();
    await next();
    // the path only: query strings can carry search text and tokens
    deps.logger.info('request', {
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      ms: Math.round(performance.now() - started),
    });
  });
  app.use(
    '*',
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) =>
        errorResponse(c, new AppError('too_large', 'The request is too large. The limit is 4 MB.')),
    }),
  );
  app.use('*', auth.optionalUser);

  // before the limiters, so that another site cannot use up a visitor's allowance either
  for (const path of [...LLM_PATHS, ...DATA_PATHS]) app.use(path, ownSiteOnly);

  const { rateLimitPerMinute } = deps.env;
  const llmLimit = rateLimit({ limit: rateLimitPerMinute, keyPrefix: 'llm' });
  const dataLimit = rateLimit({ limit: rateLimitPerMinute * 4, keyPrefix: 'data' });
  for (const path of LLM_PATHS) app.use(path, llmLimit);
  for (const path of DATA_PATHS) app.use(path, dataLimit);
  for (const { keyPrefix, paths, share } of COSTLY) {
    const limit = Math.max(3, Math.ceil(rateLimitPerMinute * share));
    const allowance = rateLimit({ limit, windowMs: COSTLY_WINDOW_MS, keyPrefix });
    for (const path of paths) app.use(path, allowance);
  }

  // AUTH_REQUIRED protects everything that costs money: model calls always, provider lookups when
  // they are Google's. Open-data lookups stay public and rate limited.
  const { authRequired } = publicConfig(deps).features;
  // Asked for but impossible to check (no Supabase, or a secret key where the public one belongs):
  // refuse the paid calls, rather than leaving them open to everyone.
  const broken = deps.env.authRequired && !authRequired && !deps.env.mock;
  if (broken) deps.logger.error('AUTH_REQUIRED is set but Supabase is not: paid endpoints are off');
  const signInMissing = createMiddleware<AuthEnv>((c) => {
    const refusal = new AppError('provider_unavailable', 'Sign-in is required here but has not been set up.');
    return Promise.resolve(errorResponse(c, refusal));
  });
  if (authRequired || broken) {
    const gate = broken ? signInMissing : auth.requireUser;
    for (const path of [...LLM_PATHS, ...(isGoogleMode(deps.env) ? PAID_DATA_PATHS : [])]) {
      app.use(path, gate);
    }
  }

  for (const group of ROUTE_GROUPS) app.route('/', group(deps));

  app.notFound((c) => {
    // vercel.json also sends requests for missing files under /assets here: a rule there lets files in
    // that folder be kept for a year, and without this header the 404 would be kept as long.
    c.header('Cache-Control', 'no-store');
    return errorResponse(c, new AppError('not_found', 'Not found.'));
  });
  app.onError((err, c) => {
    const error = toAppError(err);
    const context = { method: c.req.method, path: c.req.path, code: error.code };
    if (error.code === 'internal') deps.logger.error('unhandled error', { ...context, error: err });
    else if (error.status >= 500) deps.logger.warn('request failed', context);
    return errorResponse(c, error);
  });

  return app;
}

export default createApp(buildDeps(loadEnv()));
