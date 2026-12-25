/** Autocomplete, search, details and photo redirects. Nothing here may be cached by clients. */
import { Hono } from 'hono';
import { z } from 'zod';
import {
  AutocompleteQuerySchema,
  AutocompleteResponseSchema,
  PlaceDetailsQuerySchema,
  PlaceDetailsResponseSchema,
  PlacePhotoQuerySchema,
  PlaceSearchQuerySchema,
  PlaceSearchResponseSchema,
} from '../../shared/api.ts';
import { AppError } from '../lib/errors.ts';
import { jsonReply, queryParams } from '../lib/validate.ts';
import type { AppDeps } from '../types.ts';

const coordinates = {
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
};
const paired = (q: { lat?: number; lng?: number }) => (q.lat === undefined) === (q.lng === undefined);
const PAIR_MESSAGE = 'lat and lng go together.';

const AutocompleteSchema = AutocompleteQuerySchema.extend(coordinates).refine(paired, PAIR_MESSAGE);
const SearchSchema = PlaceSearchQuerySchema.extend(coordinates)
  .refine(paired, PAIR_MESSAGE)
  .refine((q) => Boolean(q.q?.trim()) || (Boolean(q.type) && q.lat !== undefined), {
    message: 'Provide q, or type together with lat and lng.',
  });

const point = ({ lat, lng }: { lat?: number; lng?: number }) =>
  lat === undefined || lng === undefined ? undefined : { lat, lng };

export function placesRoutes(deps: AppDeps): Hono {
  const app = new Hono();

  app.use('/places/*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
  });

  app.get('/places/autocomplete', queryParams(AutocompleteSchema), async (c) => {
    const query = c.req.valid('query');
    const suggestions = await deps.places.autocomplete({
      input: query.q,
      kind: query.kind,
      near: point(query),
      sessionToken: query.session,
      languageCode: query.lang,
      signal: c.req.raw.signal,
    });
    return jsonReply(c, AutocompleteResponseSchema, {
      suggestions,
      provider: deps.places.autocompleteProviderId ?? deps.places.id,
    });
  });

  app.get('/places/search', queryParams(SearchSchema), async (c) => {
    const query = c.req.valid('query');
    const places = await deps.places.searchText({
      // an empty query with a type and a location is a nearby search
      query: query.q?.trim() ?? '',
      near: point(query),
      radiusMeters: query.radius,
      type: query.type,
      openNow: query.openNow === 'true' ? true : undefined,
      minRating: query.minRating,
      limit: query.limit,
      languageCode: query.lang,
      signal: c.req.raw.signal,
    });
    return jsonReply(c, PlaceSearchResponseSchema, {
      places,
      provider: deps.places.id,
      attributions: deps.places.attributions(),
    });
  });

  app.get('/places/details', queryParams(PlaceDetailsQuerySchema), async (c) => {
    const query = c.req.valid('query');
    // ids are provider-scoped: the client hydrates a stored ref with the provider that issued it
    const place =
      query.provider && query.provider !== deps.places.id
        ? null
        : await deps.places.getDetails(query.id, {
            level: 'full',
            languageCode: query.lang,
            sessionToken: query.session,
            nameHint: query.name,
            signal: c.req.raw.signal,
          });
    if (!place) throw new AppError('not_found', 'Place not found.');
    return jsonReply(c, PlaceDetailsResponseSchema, { place });
  });

  app.get('/places/photo', queryParams(PlacePhotoQuerySchema), async (c) => {
    const { ref, w } = c.req.valid('query');
    const url = await deps.places.resolvePhoto(ref, w, c.req.raw.signal);
    // only a path on this site or an https URL is a safe redirect target
    if (!url || !/^(https:\/\/|\/(?![/\\]))/.test(url)) {
      throw new AppError('not_found', 'Photo not found.');
    }
    return c.redirect(url, 302);
  });

  return app;
}
