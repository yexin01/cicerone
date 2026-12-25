/**
 * One typed function per API route. Requests take the zod *input* type (server defaults may be
 * omitted); responses are validated. Each rejects with an `ApiError`.
 */

import { z } from 'zod';
import {
  API_PATHS,
  AlternativesResponseSchema,
  AutocompleteResponseSchema,
  BriefResponseSchema,
  ChatStreamEventSchema,
  FxResponseSchema,
  ImportBookingResponseSchema,
  ImportResponseSchema,
  InspireResponseSchema,
  LearnResponseSchema,
  LegsResponseSchema,
  MatrixResponseSchema,
  ParseTripResponseSchema,
  PlaceDetailsResponseSchema,
  PlaceSearchResponseSchema,
  PlanStreamEventSchema,
  PublicConfigSchema,
  VerifyResponseSchema,
  WeatherResponseSchema,
} from '../../../shared/api.ts';
import type {
  AlternativesRequestSchema,
  AutocompleteQuery,
  BriefRequestSchema,
  ChatRequestSchema,
  ChatStreamEvent,
  FxQuery,
  GenerateRequestSchema,
  ImportBookingRequestSchema,
  ImportImageRequestSchema,
  ImportTextRequestSchema,
  ImportUrlRequestSchema,
  InspireRequestSchema,
  LearnRequestSchema,
  LegsRequestSchema,
  MatrixRequestSchema,
  ParseTripRequestSchema,
  PlaceDetailsQuery,
  PlaceSearchQuery,
  PlanStreamEvent,
  RefineRequestSchema,
  VerifyRequestSchema,
  WeatherQuery,
} from '../../../shared/api.ts';
import { apiFetch } from './client.ts';
import type { QueryParams } from './client.ts';
import { postSSE } from './sse.ts';

export interface CallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface StreamCallOptions<E> {
  signal?: AbortSignal;
  /** Every event except `error`, which rejects the call instead. */
  onEvent?: (event: E) => void;
  idleTimeoutMs?: number;
}

export type PlanProgressEvent = Exclude<PlanStreamEvent, { type: 'error' }>;
export type PlanResult = Extract<PlanStreamEvent, { type: 'result' }>;
export type ChatEvent = Exclude<ChatStreamEvent, { type: 'error' }>;

export type AutocompleteParams = Omit<AutocompleteQuery, 'kind'> & { kind?: AutocompleteQuery['kind'] };
export type PlaceSearchParams = Omit<PlaceSearchQuery, 'limit' | 'openNow'> & {
  limit?: number;
  openNow?: boolean;
};
export type PlaceDetailsParams = PlaceDetailsQuery & {
  /** Planned visit date. Sent along; the route may ignore it. */
  forDate?: string;
};
export type WeatherParams = Omit<WeatherQuery, 'hourly'> & { hourly?: boolean };

/** Calls that wait for a language model. */
const LLM_TIMEOUT_MS = 120_000;
const VERIFY_TIMEOUT_MS = 90_000;
const PLACES_TIMEOUT_MS = 15_000;

const HealthSchema = z.object({ ok: z.boolean() });
export type Health = z.infer<typeof HealthSchema>;

function get<S extends z.ZodType>(
  path: string,
  schema: S,
  query: QueryParams | undefined,
  options: CallOptions,
  timeoutMs?: number,
) {
  return apiFetch(path, {
    schema,
    ...(query ? { query } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...pickTimeout(options.timeoutMs ?? timeoutMs),
  });
}

function post<S extends z.ZodType>(
  path: string,
  schema: S,
  body: unknown,
  options: CallOptions,
  timeoutMs?: number,
) {
  return apiFetch(path, {
    method: 'POST',
    schema,
    body,
    ...(options.signal ? { signal: options.signal } : {}),
    ...pickTimeout(options.timeoutMs ?? timeoutMs),
  });
}

const pickTimeout = (timeoutMs: number | undefined) => (timeoutMs === undefined ? {} : { timeoutMs });

export const getHealth = (options: CallOptions = {}) =>
  get(API_PATHS.health, HealthSchema, undefined, options);

export const getConfig = (options: CallOptions = {}) =>
  get(API_PATHS.config, PublicConfigSchema, undefined, options, PLACES_TIMEOUT_MS);

/* Planning ----------------------------------------------------------- */

export async function generateTrip(
  request: z.input<typeof GenerateRequestSchema>,
  options: StreamCallOptions<PlanProgressEvent> = {},
): Promise<PlanResult> {
  const { event } = await postSSE(API_PATHS.tripsGenerate, request, {
    ...options,
    schema: PlanStreamEventSchema,
    terminal: ['result'],
  });
  return event;
}

export async function refineTrip(
  request: z.input<typeof RefineRequestSchema>,
  options: StreamCallOptions<PlanProgressEvent> = {},
): Promise<PlanResult> {
  const { event } = await postSSE(API_PATHS.tripsRefine, request, {
    ...options,
    schema: PlanStreamEventSchema,
    terminal: ['result'],
  });
  return event;
}

export const verifyTrip = (request: z.input<typeof VerifyRequestSchema>, options: CallOptions = {}) =>
  post(API_PATHS.tripsVerify, VerifyResponseSchema, request, options, VERIFY_TIMEOUT_MS);

export const getAlternatives = (
  request: z.input<typeof AlternativesRequestSchema>,
  options: CallOptions = {},
) => post(API_PATHS.tripsAlternatives, AlternativesResponseSchema, request, options, LLM_TIMEOUT_MS);

export const parseTrip = (request: z.input<typeof ParseTripRequestSchema>, options: CallOptions = {}) =>
  post(API_PATHS.tripsParse, ParseTripResponseSchema, request, options, LLM_TIMEOUT_MS);

/* Chat --------------------------------------------------------------- */

export async function streamChat(
  request: z.input<typeof ChatRequestSchema>,
  options: StreamCallOptions<ChatEvent> = {},
): Promise<{ skipped: number }> {
  const { skipped } = await postSSE(API_PATHS.chat, request, {
    ...options,
    schema: ChatStreamEventSchema,
    terminal: ['done'],
  });
  return { skipped };
}

/* Places ------------------------------------------------------------- */

export const autocompletePlaces = (params: AutocompleteParams, options: CallOptions = {}) =>
  get(API_PATHS.placesAutocomplete, AutocompleteResponseSchema, { ...params }, options, PLACES_TIMEOUT_MS);

export const searchPlaces = (params: PlaceSearchParams, options: CallOptions = {}) =>
  get(API_PATHS.placesSearch, PlaceSearchResponseSchema, { ...params }, options, PLACES_TIMEOUT_MS);

export const getPlaceDetails = (params: PlaceDetailsParams, options: CallOptions = {}) =>
  get(
    API_PATHS.placesDetails,
    PlaceDetailsResponseSchema,
    // the name is only a hint for matching, and a stop's title may be longer than the server takes
    { ...params, ...(params.name ? { name: params.name.slice(0, 200) } : {}) },
    options,
    PLACES_TIMEOUT_MS,
  );

/** For `<img src>`. `PlacePhoto.url` from the server is already such a URL; use it as is. */
export function placePhotoUrl(ref: string, width = 640): string {
  const w = Math.min(1600, Math.max(64, Math.round(width)));
  return `${API_PATHS.placesPhoto}?${new URLSearchParams({ ref, w: String(w) }).toString()}`;
}

/* Routing and weather ------------------------------------------------ */

export const getLegs = (request: z.input<typeof LegsRequestSchema>, options: CallOptions = {}) =>
  post(API_PATHS.routesLegs, LegsResponseSchema, request, options);

export const getMatrix = (request: z.input<typeof MatrixRequestSchema>, options: CallOptions = {}) =>
  post(API_PATHS.routesMatrix, MatrixResponseSchema, request, options);

export const getWeather = (params: WeatherParams, options: CallOptions = {}) =>
  get(API_PATHS.weather, WeatherResponseSchema, { ...params }, options);

/* Imports ------------------------------------------------------------ */

export const importUrl = (request: z.input<typeof ImportUrlRequestSchema>, options: CallOptions = {}) =>
  post(API_PATHS.importUrl, ImportResponseSchema, request, options, LLM_TIMEOUT_MS);

export const importText = (request: z.input<typeof ImportTextRequestSchema>, options: CallOptions = {}) =>
  post(API_PATHS.importText, ImportResponseSchema, request, options, LLM_TIMEOUT_MS);

export const importImage = (request: z.input<typeof ImportImageRequestSchema>, options: CallOptions = {}) =>
  post(API_PATHS.importImage, ImportResponseSchema, request, options, LLM_TIMEOUT_MS);

export const importBooking = (
  request: z.input<typeof ImportBookingRequestSchema>,
  options: CallOptions = {},
) => post(API_PATHS.importBooking, ImportBookingResponseSchema, request, options, LLM_TIMEOUT_MS);

/* Destination, money, personalization -------------------------------- */

export const getBrief = (request: z.input<typeof BriefRequestSchema>, options: CallOptions = {}) =>
  post(API_PATHS.destinationBrief, BriefResponseSchema, request, options, LLM_TIMEOUT_MS);

export const getInspiration = (request: z.input<typeof InspireRequestSchema>, options: CallOptions = {}) =>
  post(API_PATHS.inspire, InspireResponseSchema, request, options, LLM_TIMEOUT_MS);

export const getFx = (params: FxQuery, options: CallOptions = {}) =>
  get(API_PATHS.fx, FxResponseSchema, { ...params }, options);

export const learnProfile = (request: z.input<typeof LearnRequestSchema>, options: CallOptions = {}) =>
  post(API_PATHS.profileLearn, LearnResponseSchema, request, options, LLM_TIMEOUT_MS);
