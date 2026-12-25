/** `POST /api/profile/learn`. */
import { Hono } from 'hono';
import { LearnRequestSchema, LearnResponseSchema } from '../../shared/api.ts';
import { learnFromSignals } from '../agent/personalization/index.ts';
import { requireLlm } from '../lib/llm.ts';
import { jsonBody, jsonReply } from '../lib/validate.ts';
import type { AppDeps } from '../types.ts';

export function profileRoutes(deps: AppDeps): Hono {
  const app = new Hono();

  app.post('/profile/learn', jsonBody(LearnRequestSchema), async (c) => {
    requireLlm(deps);
    const result = await learnFromSignals(deps, c.req.valid('json'), c.req.raw.signal);
    return jsonReply(c, LearnResponseSchema, result);
  });

  return app;
}
