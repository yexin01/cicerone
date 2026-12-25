/** Standalone server: `node server/node.ts` (Node >= 22.18 strips the types natively). */
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { compress } from 'hono/compress';
import { secureHeaders } from 'hono/secure-headers';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import api from './app.ts';
import { securityHeaders } from './security.ts';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const indexHtml = readFileSync(`${dist}/index.html`, 'utf8');

const server = new Hono();
// the API answers everything under /api, unknown paths included, so they never reach the SPA
server.all('/api/*', (c) => {
  const { headers } = c.req.raw;
  if (!headers.has('x-forwarded-for') && !headers.has('x-real-ip')) {
    // without a proxy in front, the rate limiter keys on the socket address
    headers.set('x-real-ip', getConnInfo(c).remote.address ?? 'unknown');
  }
  return api.fetch(c.req.raw, c.env);
});

server.use('*', secureHeaders(securityHeaders), compress());
server.use(
  '/assets/*',
  serveStatic({
    root: dist,
    onFound: (_path, c) => c.header('Cache-Control', 'public, max-age=31536000, immutable'),
  }),
);
server.get('/assets/*', (c) => c.notFound());
server.use('*', serveStatic({ root: dist }));
server.get('*', (c) => c.html(indexHtml, 200, { 'Cache-Control': 'no-cache' }));

const port = Number(process.env.PORT ?? 3000);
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
