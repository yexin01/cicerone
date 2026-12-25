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
import { jsonBody, jsonReply } from '../lib/validate.ts';
import type { AppDeps } from '../types.ts';

export function importRoutes(deps: AppDeps): Hono {
  const app = new Hono();

  // the model is required only where code cannot read the input itself, so the agents ask for it
  app.post('/import/url', jsonBody(ImportUrlRequestSchema), async (c) => {
    const result = await importFromUrl(deps, c.req.valid('json'), c.req.raw.signal);
    return jsonReply(c, ImportResponseSchema, result);
  });

  app.post('/import/text', jsonBody(ImportTextRequestSchema), async (c) => {
    const result = await importFromText(deps, c.req.valid('json'), c.req.raw.signal);
    return jsonReply(c, ImportResponseSchema, result);
  });

  app.post('/import/image', jsonBody(ImportImageRequestSchema), async (c) => {
    const result = await importFromImage(deps, c.req.valid('json'), c.req.raw.signal);
    return jsonReply(c, ImportResponseSchema, result);
  });

  app.post('/import/booking', jsonBody(ImportBookingRequestSchema), async (c) => {
    const result = await importBooking(deps, c.req.valid('json'), c.req.raw.signal);
    return jsonReply(c, ImportBookingResponseSchema, result);
  });

  return app;
}
