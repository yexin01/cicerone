/** Standalone server: `node server/node.ts` (Node >= 22.18 strips the types natively). */
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { compress } from 'hono/compress';
import { secureHeaders } from 'hono/secure-headers';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isGoogleMode, loadEnv, setting } from './env.ts';
import { parseTrustedHops, resolveClientIp } from './lib/clientIp.ts';
import { readToEnd, standaloneDefaults } from './lib/standalone.ts';
import { securityHeaders } from './security.ts';

// Opening-hours rules are evaluated on the process clock. UTC keeps the results identical on every
// host and free of a host zone's daylight-saving gaps; times shown to travelers carry their own zone.
process.env.TZ = 'UTC';

const { port } = standaloneDefaults(process.env);
// loaded only now: the app reads the environment as it is built
const { default: api } = await import('./app.ts');

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const indexHtml = readFileSync(`${dist}/index.html`, 'utf8');
const trustedHops = parseTrustedHops(setting(process.env, 'TRUST_PROXY'));

const server = new Hono();
// the API answers everything under /api, unknown paths included, so they never reach the SPA
server.all('/api/*', async (c) => {
  const { headers } = c.req.raw;
  // The rate limiter keys on x-real-ip. Whatever the client sent is replaced by what this server
  // observed: the socket address, or the trusted part of the proxy chain (TRUST_PROXY).
  const clientIp = resolveClientIp({
    forwardedFor: headers.get('x-forwarded-for'),
    socketAddress: getConnInfo(c).remote.address,
    trustedHops,
  });
  headers.set('x-real-ip', clientIp);
  headers.delete('x-forwarded-for');
  const answer = await api.fetch(c.req.raw, c.env);
  readToEnd(c.req.raw, answer);
  return answer;
});

server.use('*', secureHeaders(securityHeaders({ googleMap: isGoogleMode(loadEnv()) })), compress());
server.use(
  '/assets/*',
  serveStatic({
    root: dist,
    onFound: (_path, c) => c.header('Cache-Control', 'public, max-age=31536000, immutable'),
  }),
);
server.get('/assets/*', (c) => c.notFound());
server.use(
  '*',
  serveStatic({
    root: dist,
    // These keep their names from one build to the next: left to guess, a browser may reuse a page
    // whose scripts are gone.
    onFound: (path, c) => {
      if (/\.(html|js|webmanifest)$/.test(path)) c.header('Cache-Control', 'no-cache');
    },
  }),
);
server.get('*', (c) => c.html(indexHtml, 200, { 'Cache-Control': 'no-cache' }));

const http = serve({ fetch: server.fetch, port, hostname: '0.0.0.0' }, (info) => {
  console.log(`listening on http://localhost:${info.port}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    http.close(() => process.exit(0));
    // open SSE streams would otherwise hold the process forever
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}
