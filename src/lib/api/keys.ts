/**
 * TanStack Query keys. Every key starts with its area, so a feature can invalidate a whole area
 * (`queryClient.invalidateQueries({ queryKey: queryKeys.places() })`).
 */

import type { BriefRequestSchema, InspireRequestSchema } from '../../../shared/api.ts';
import type { PlaceRef } from '../../../shared/schemas.ts';
import type { z } from 'zod';
import type {
  AutocompleteParams,
  PlaceDetailsParams,
  PlaceSearchParams,
  WeatherParams,
} from './endpoints.ts';

export const queryKeys = {
  config: () => ['config'] as const,
  weather: (params: WeatherParams) =>
    ['weather', params.lat, params.lng, params.start, params.end, params.hourly ?? false] as const,
  places: () => ['places'] as const,
  placeDetails: (ref: Pick<PlaceRef, 'provider' | 'id'>, opts: Partial<PlaceDetailsParams> = {}) =>
    [
      'places',
      'details',
      ref.provider,
      ref.id,
      opts.lang ?? null,
      opts.forDate ?? null,
      opts.name ?? null,
    ] as const,
  placeSearch: (params: PlaceSearchParams) => ['places', 'search', params] as const,
  /** The session token is left out on purpose: it groups billing, not results. */
  autocomplete: (params: Omit<AutocompleteParams, 'session'>) => ['places', 'autocomplete', params] as const,
  /** Profile and activity hints are left out, so that editing a trip does not regenerate the brief. */
  brief: (request: z.input<typeof BriefRequestSchema>) =>
    [
      'brief',
      request.destination,
      request.countryCode ?? null,
      request.startDate ?? null,
      request.endDate ?? null,
      request.homeCurrency ?? null,
      request.passportCountry ?? null,
      request.language ?? null,
    ] as const,
  fx: (base: string, quote: string) => ['fx', base, quote] as const,
  /** The profile is left out for the same reason (undefined values do not enter the hash). */
  inspire: (request: z.input<typeof InspireRequestSchema>) =>
    ['inspire', { ...request, profile: undefined }] as const,
  alternatives: (tripId: string, activityId: string, title: string, hint?: string) =>
    ['alternatives', tripId, activityId, title, hint ?? null] as const,
};
