/** `GET /api/health` and `GET /api/config`. */
import { Hono } from 'hono';
import { publicConfig } from '../deps.ts';
import type { AppDeps } from '../types.ts';

export function configRoutes(deps: AppDeps): Hono {
  const app = new Hono();
  app.get('/health', (c) =>
    c.json({ ok: true, mode: deps.env.mock ? 'mock' : 'live', version: deps.env.version }),
  );
  // every page load waits for this answer, so it is built from the environment alone
  app.get('/config', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(publicConfig(deps));
  });
  return app;
}
