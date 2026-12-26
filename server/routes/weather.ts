/** `GET /api/weather`. */
import { Hono } from 'hono';
import { diffDays, isValidDate } from '../../shared/engine/time.ts';
import { WeatherQuerySchema, WeatherResponseSchema } from '../../shared/api.ts';
import { jsonReply, queryParams } from '../lib/validate.ts';
import type { AppDeps } from '../types.ts';

const MAX_DAYS = 31;

const RangeSchema = WeatherQuerySchema.refine((q) => isValidDate(q.start) && isValidDate(q.end), {
  message: 'start and end must be real calendar dates.',
  abort: true,
}).refine(
  (q) => {
    const span = diffDays(q.start, q.end);
    return span >= 0 && span < MAX_DAYS;
  },
  { message: `end must not be before start, and the range may cover at most ${MAX_DAYS} days.` },
);

export function weatherRoutes(deps: AppDeps): Hono {
  const app = new Hono();

  app.get('/weather', queryParams(RangeSchema), async (c) => {
    const { lat, lng, start, end, hourly } = c.req.valid('query');
    const days = await deps.weather.getDaily({
      location: { lat, lng },
      start,
      end,
      hourly: hourly === 'true',
      signal: c.req.raw.signal,
    });
    // Google content may not be kept at all; open data may stay briefly in the person's own browser
    c.header('Cache-Control', deps.weather.id === 'google' ? 'no-store' : 'private, max-age=600');
    return jsonReply(c, WeatherResponseSchema, {
      days,
      provider: deps.weather.id,
      attribution: deps.weather.attribution(),
    });
  });

  return app;
}
