/** Destination intelligence: the brief, "where should I go?" and exchange rates. */
import { Hono } from 'hono';
import {
  BriefRequestSchema,
  BriefResponseSchema,
  FxQuerySchema,
  FxResponseSchema,
  InspireRequestSchema,
  InspireResponseSchema,
} from '../../shared/api.ts';
import { buildBrief, inspire } from '../agent/brief/index.ts';
import { AppError } from '../lib/errors.ts';
import { requireLlm } from '../lib/llm.ts';
import { jsonBody, jsonReply, queryParams } from '../lib/validate.ts';
import type { AppDeps } from '../types.ts';

export function briefRoutes(deps: AppDeps): Hono {
  const app = new Hono();

  // no model needed: without one the brief holds the facts alone
  app.post('/destination/brief', jsonBody(BriefRequestSchema), async (c) => {
    const result = await buildBrief(deps, c.req.valid('json'), c.req.raw.signal);
    // live updates and weather-based lines are for viewing now, not for keeping
    c.header('Cache-Control', 'no-store');
    return jsonReply(c, BriefResponseSchema, result);
  });

  app.post('/inspire', jsonBody(InspireRequestSchema), async (c) => {
    requireLlm(deps);
    const result = await inspire(deps, c.req.valid('json'), c.req.raw.signal);
    c.header('Cache-Control', 'no-store');
    return jsonReply(c, InspireResponseSchema, result);
  });

  app.get('/fx', queryParams(FxQuerySchema), async (c) => {
    const { base, quote } = c.req.valid('query');
    const rate = await deps.facts.fx({
      base: base.toUpperCase(),
      quote: quote.toUpperCase(),
      signal: c.req.raw.signal,
    });
    if (!rate) throw new AppError('not_found', 'No exchange rate for that currency pair.');
    return jsonReply(c, FxResponseSchema, rate);
  });

  return app;
}
