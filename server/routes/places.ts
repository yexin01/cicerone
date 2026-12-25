/** Autocomplete, search, details and photo redirects. Nothing here may be cached by clients. */
import { Hono } from 'hono';
import { z } from 'zod';
import { isValidDate } from '../../shared/engine/time.ts';
import {
  AutocompleteQuerySchema,
  AutocompleteResponseSchema,
  PlaceDetailsQuerySchema,
  PlaceDetailsResponseSchema,
  PlacePhotoQuerySchema,
  PlaceSearchQuerySchema,
  PlaceSearchResponseSchema,
} from '../../shared/api.ts';
import type { PlaceProviderId } from '../../shared/schemas.ts';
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

// the shared schema checks the shape only; "2027-02-30" is not a day anyone can visit
const DetailsSchema = PlaceDetailsQuerySchema.refine((q) => !q.forDate || isValidDate(q.forDate), {
  message: 'forDate is not a calendar date.',
  path: ['forDate'],
});

const point = ({ lat, lng }: { lat?: number; lng?: number }) =>
  lat === undefined || lng === undefined ? undefined : { lat, lng };

/** Where each provider's photos live. We never redirect anywhere else. */
const PHOTO_HOSTS: Record<PlaceProviderId, string[]> = {
  google: ['googleusercontent.com', 'ggpht.com'],
  osm: ['upload.wikimedia.org'],
  wikipedia: ['upload.wikimedia.org'],
  mock: [],
};

function photoTarget(url: string, provider: PlaceProviderId): string | null {
  // the demo art is served by this site; a plain path cannot lead anywhere else
  if (provider === 'mock') return /^\/(?!\/)[\w./-]*$/.test(url) ? url : null;
  const parsed = URL.parse(url);
  if (parsed?.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return null;
  const { hostname } = parsed;
  const known = PHOTO_HOSTS[provider].some((host) => hostname === host || hostname.endsWith(`.${host}`));
  return known ? parsed.href : null;
}

/**
 * Ids are provider-scoped: a stored ref is hydrated by the provider that issued it. In Google mode
 * OpenStreetMap still answers for its own ids.
 */
function answersFor(current: PlaceProviderId, asked: PlaceProviderId | undefined, id: string): boolean {
  return !asked || asked === current || (current === 'google' && asked === 'osm' && id.startsWith('osm:'));
}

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
      keepName: query.keepName === 'true',
      signal: c.req.raw.signal,
    });
    return jsonReply(c, AutocompleteResponseSchema, {
      suggestions,
      // who answered, which is what the list is credited to
      provider: suggestions[0]?.provider ?? deps.places.autocompleteProviderId ?? deps.places.id,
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
    const credits = places.flatMap((place) => place.attributions ?? []);
    return jsonReply(c, PlaceSearchResponseSchema, {
      places,
      provider: deps.places.id,
      attributions: [...new Set([...deps.places.attributions(), ...credits])],
    });
  });

  app.get('/places/details', queryParams(DetailsSchema), async (c) => {
    const query = c.req.valid('query');
    const place = answersFor(deps.places.id, query.provider, query.id)
      ? await deps.places.getDetails(query.id, {
          level: 'full',
          languageCode: query.lang,
          sessionToken: query.session,
          nameHint: query.name,
          forDate: query.forDate,
          signal: c.req.raw.signal,
        })
      : null;
    if (!place) throw new AppError('not_found', 'Place not found.');
    return jsonReply(c, PlaceDetailsResponseSchema, { place });
  });

  app.get('/places/photo', queryParams(PlacePhotoQuerySchema), async (c) => {
    const { ref, w } = c.req.valid('query');
    const url = await deps.places.resolvePhoto(ref, w, c.req.raw.signal);
    const target = url ? photoTarget(url, deps.places.id) : null;
    if (!target) throw new AppError('not_found', 'Photo not found.');
    return c.redirect(target, 302);
  });

  return app;
}
