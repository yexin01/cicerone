/** "Start from anywhere": links, notes, screenshots and booking confirmations. */
import { Hono } from 'hono';
import {
  ImportBookingRequestSchema,
  ImportBookingResponseSchema,
  ImportImageRequestSchema,
  ImportResponseSchema,
  ImportTextRequestSchema,
  ImportUrlRequestSchema,
} from '../../shared/api.ts';
import { importBooking, importFromImage, importFromText, importFromUrl } from '../agent/import/index.ts';
import { requireLlm } from '../lib/llm.ts';
import { jsonBody, jsonReply } from '../lib/validate.ts';
import type { AppDeps } from '../types.ts';

export function importRoutes(deps: AppDeps): Hono {
  const app = new Hono();

  app.post('/import/url', jsonBody(ImportUrlRequestSchema), async (c) => {
    requireLlm(deps);
    const result = await importFromUrl(deps, c.req.valid('json'), c.req.raw.signal);
    return jsonReply(c, ImportResponseSchema, result);
  });

  app.post('/import/text', jsonBody(ImportTextRequestSchema), async (c) => {
    requireLlm(deps);
    const result = await importFromText(deps, c.req.valid('json'), c.req.raw.signal);
    return jsonReply(c, ImportResponseSchema, result);
  });

  app.post('/import/image', jsonBody(ImportImageRequestSchema), async (c) => {
    requireLlm(deps);
    const result = await importFromImage(deps, c.req.valid('json'), c.req.raw.signal);
    return jsonReply(c, ImportResponseSchema, result);
  });

  app.post('/import/booking', jsonBody(ImportBookingRequestSchema), async (c) => {
    requireLlm(deps);
    const result = await importBooking(deps, c.req.valid('json'), c.req.raw.signal);
    return jsonReply(c, ImportBookingResponseSchema, result);
  });

  return app;
}
