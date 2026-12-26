/** Planning: generate and refine stream progress; verify, alternatives and parse answer JSON. */
import { Hono } from 'hono';
import {
  AlternativesRequestSchema,
  AlternativesResponseSchema,
  GenerateRequestSchema,
  ParseTripRequestSchema,
  ParseTripResponseSchema,
  RefineRequestSchema,
  VerifyRequestSchema,
  VerifyResponseSchema,
  type PlanStreamEvent,
} from '../../shared/api.ts';
import {
  generateTrip,
  parseTripText,
  refineTrip,
  suggestAlternatives,
  verifyTrip,
} from '../agent/planner/index.ts';
import { CAPS } from '../agent/planner/limits.ts';
import { requireLlm } from '../lib/llm.ts';
import { workLimit } from '../lib/rateLimit.ts';
import { sse } from '../lib/sse.ts';
import { jsonBody, jsonReply } from '../lib/validate.ts';
import type { AppDeps } from '../types.ts';

export function tripsRoutes(deps: AppDeps): Hono {
  const app = new Hono();
  const { logger } = deps;
  // a verification is one request but a paid lookup for every stop in it and for the stay, so those
  // are counted too
  const lookups = workLimit({
    limit: Math.max(2 * (CAPS.verifyActivities + 1), deps.env.rateLimitPerMinute * 20),
  });

  app.post('/trips/generate', jsonBody(GenerateRequestSchema), (c) => {
    requireLlm(deps);
    const body = c.req.valid('json');
    return sse<PlanStreamEvent>(c, (send, signal) => generateTrip(deps, body, send, signal), { logger });
  });

  app.post('/trips/refine', jsonBody(RefineRequestSchema), (c) => {
    requireLlm(deps);
    const body = c.req.valid('json');
    return sse<PlanStreamEvent>(c, (send, signal) => refineTrip(deps, body, send, signal), { logger });
  });

  // verification is deterministic: it works without a model
  app.post('/trips/verify', jsonBody(VerifyRequestSchema), async (c) => {
    const body = c.req.valid('json');
    // counted in the trip itself: one id can stand for many stops
    const asked = body.activityIds && new Set(body.activityIds);
    const stops = body.itinerary.days
      .flatMap((day) => day.activities)
      .filter((a) => !asked || asked.has(a.id));
    const stay = !asked || body.stay ? 1 : 0;
    const refusal = lookups(c, Math.min(stops.length, CAPS.verifyActivities) + stay);
    if (refusal) return refusal;
    return jsonReply(c, VerifyResponseSchema, await verifyTrip(deps, body, c.req.raw.signal));
  });

  app.post('/trips/alternatives', jsonBody(AlternativesRequestSchema), async (c) => {
    requireLlm(deps);
    const result = await suggestAlternatives(deps, c.req.valid('json'), c.req.raw.signal);
    return jsonReply(c, AlternativesResponseSchema, result);
  });

  app.post('/trips/parse', jsonBody(ParseTripRequestSchema), async (c) => {
    requireLlm(deps);
    const result = await parseTripText(deps, c.req.valid('json'), c.req.raw.signal);
    return jsonReply(c, ParseTripResponseSchema, result);
  });

  return app;
}
