/** `GET /api/health` and `GET /api/config`. */
import { Hono } from 'hono';
import { publicConfig } from '../deps.ts';
import type { AppDeps, LlmProvider } from '../types.ts';

const MODELS_TIMEOUT_MS = 1000;

/** Model ids are informational, so a provider that is slow to resolve them must not delay the app. */
function modelIds(llm: LlmProvider): Promise<{ smart: string; fast: string } | undefined> {
  const late = new Promise<undefined>((resolve) => {
    AbortSignal.timeout(MODELS_TIMEOUT_MS).addEventListener('abort', () => resolve(undefined));
  });
  return Promise.race([llm.describe(), late]).catch(() => undefined);
}

export function configRoutes(deps: AppDeps): Hono {
  const app = new Hono();
  app.get('/health', (c) =>
    c.json({ ok: true, mode: deps.env.mock ? 'mock' : 'live', version: deps.env.version }),
  );
  app.get('/config', async (c) => {
    c.header('Cache-Control', 'no-store');
    const models = deps.llm ? await modelIds(deps.llm) : undefined;
    return c.json({ ...publicConfig(deps), models });
  });
  return app;
}
