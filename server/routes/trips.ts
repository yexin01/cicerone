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
import { requireLlm } from '../lib/llm.ts';
import { sse } from '../lib/sse.ts';
import { jsonBody, jsonReply } from '../lib/validate.ts';
import type { AppDeps } from '../types.ts';

export function tripsRoutes(deps: AppDeps): Hono {
  const app = new Hono();
  const { logger } = deps;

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
  app.post('/trips/verify', jsonBody(VerifyRequestSchema), async (c) =>
    jsonReply(c, VerifyResponseSchema, await verifyTrip(deps, c.req.valid('json'), c.req.raw.signal)),
  );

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
