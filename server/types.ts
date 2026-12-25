/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Server-side seams.
 *
 * Everything that talks to the outside world (LLM, places, routing, weather, web pages) sits behind
 * one of these interfaces. Route handlers and agents receive an `AppDeps` object and never import a
 * concrete provider, which keeps them testable with the mock providers and lets the server degrade
 * gracefully when a key is missing (Google -> open data -> estimates).
 */

import type { z } from 'zod';
import type {
  DailyWeather,
  LatLng,
  PlaceDetails,
  PlaceProviderId,
  PlaceSummary,
  SourceRef,
  TransportOption,
  TravelMode,
} from '../shared/schemas';
import type { AutocompleteSuggestion } from '../shared/api';

/* ------------------------------------------------------------------ */
/* Environment                                                         */
/* ------------------------------------------------------------------ */

/** Parsed, typed process environment. Built once by `server/env.ts`. */
export interface Env {
  /** `CICERONE_MOCK=1`: use deterministic mock providers for everything. */
  mock: boolean;
  /** `GEMINI_API_KEY` (falls back to `GOOGLE_API_KEY`, then legacy `API_KEY`). */
  geminiApiKey?: string;
  /** Optional pinned model ids. When unset the provider auto-selects from `models.list()`. */
  geminiModelSmart?: string;
  geminiModelFast?: string;
  /** Server-side Google Maps Platform key (Places, Routes, Weather...). `GOOGLE_MAPS_API_KEY`. */
  googleMapsServerKey?: string;
  /** Browser key for Maps JavaScript API, exposed through `/api/config`. `GOOGLE_MAPS_BROWSER_KEY`. */
  googleMapsBrowserKey?: string;
  googleMapsMapId?: string;
  /** `GOOGLE_MAPS_EEA=1` when the billing account is in the EEA. */
  googleMapsEea: boolean;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  /** Contact (URL or email) put in the User-Agent for OSM / Wikimedia APIs. `CICERONE_CONTACT`. */
  contact?: string;
  /** Raster tile template for the fallback map. */
  tileUrl?: string;
  tileAttribution?: string;
  /** Requests per minute per client for expensive endpoints. */
  rateLimitPerMinute: number;
  nodeEnv: 'development' | 'test' | 'production';
  version: string;
}

/* ------------------------------------------------------------------ */
/* LLM                                                                 */
/* ------------------------------------------------------------------ */

/** `smart` = best reasoning model for planning; `fast` = cheap/quick model for extraction and chat. */
export type LlmTier = 'smart' | 'fast';

export interface LlmImage {
  mimeType: string;
  dataBase64: string;
}

export interface LlmMessage {
  role: 'user' | 'model';
  text: string;
  images?: LlmImage[];
}

/** Built-in grounding tools executed by the model provider. */
export interface LlmGrounding {
  /** Google Search grounding: fresh web facts with citations. */
  googleSearch?: boolean;
  /** Google Maps grounding: real places with place ids. Optionally biased around a point. */
  googleMaps?: boolean | { near?: LatLng };
  /** Let the model read the URLs that appear in the prompt. */
  urlContext?: boolean;
  /** BCP 47 language for grounded results. */
  languageCode?: string;
}

export interface LlmBaseRequest {
  tier: LlmTier;
  system?: string;
  /** Provide either `prompt` or `messages` (whose last entry must be a user message). */
  prompt?: string;
  messages?: LlmMessage[];
  /** Images attached to `prompt`. */
  images?: LlmImage[];
  grounding?: LlmGrounding;
  /** Ignored by models that do not support it. */
  temperature?: number;
  maxOutputTokens?: number;
  /** Reasoning effort hint; the provider maps it to the model's thinking controls. */
  thinking?: 'off' | 'low' | 'medium' | 'high';
  signal?: AbortSignal;
  /** Short label for logs and metrics, e.g. `planner.draft`. */
  purpose?: string;
}

export interface LlmUsage {
  inputTokens?: number;
  outputTokens?: number;
  thoughtTokens?: number;
  totalTokens?: number;
}

/** A place returned by Google Maps grounding. Coordinates are not included by the API. */
export interface GroundedPlace {
  /** Bare Google place id (without the `places/` prefix) when available. */
  placeId?: string;
  title: string;
  uri?: string;
  text?: string;
}

export interface LlmTextResult {
  text: string;
  /** De-duplicated web sources from search grounding / URL context. */
  sources: SourceRef[];
  /** Places from Maps grounding. */
  places: GroundedPlace[];
  searchQueries?: string[];
  /** Google Search Suggestions HTML that must be displayed with the answer when present. */
  searchEntryPointHtml?: string;
  model: string;
  usage?: LlmUsage;
}

export interface LlmObjectRequest<T> extends LlmBaseRequest {
  /** Must be a `z.object(...)`. The provider converts it to JSON Schema and validates the output. */
  schema: z.ZodType<T>;
  schemaName?: string;
  /** How many times to ask the model to repair output that fails validation. Default 1. */
  maxRepairs?: number;
}

export interface LlmObjectResult<T> extends Omit<LlmTextResult, 'text'> {
  object: T;
  rawText: string;
}

/** A function tool the agent loop can call. `execute` must return JSON-serializable data. */
export interface LlmToolDef<A = unknown> {
  /** `^[a-zA-Z_][a-zA-Z0-9_]{0,62}$` */
  name: string;
  description: string;
  /** A `z.object(...)` describing the arguments. */
  parameters: z.ZodType<A>;
  execute: (args: A, ctx: { signal?: AbortSignal }) => Promise<unknown>;
}

export type LlmStreamEvent =
  | { type: 'text-delta'; text: string }
  | { type: 'finish'; result: LlmTextResult };

export type LlmAgentEvent =
  | { type: 'text-delta'; text: string }
  | { type: 'tool-call'; id: string; name: string; args: unknown }
  | { type: 'tool-result'; id: string; name: string; result?: unknown; error?: string; durationMs: number }
  | {
      type: 'finish';
      /** Full assistant text of the final step. */
      text: string;
      steps: number;
      stopReason: 'complete' | 'max-steps' | 'aborted';
      model: string;
      usage?: LlmUsage;
    };

export interface LlmAgentRequest extends Omit<LlmBaseRequest, 'prompt' | 'images' | 'grounding'> {
  messages: LlmMessage[];
  tools: LlmToolDef<any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Maximum model turns. Default 8. */
  maxSteps?: number;
}

export type LlmErrorCode =
  | 'not_configured'
  | 'rate_limited'
  | 'overloaded'
  | 'invalid_output'
  | 'safety_blocked'
  | 'aborted'
  | 'timeout'
  | 'upstream';

/** Every LLM failure surfaces as this error so callers can map it to an `ApiErrorCode`. */
export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly retryable: boolean;
  readonly status?: number;
  constructor(code: LlmErrorCode, message: string, opts: { retryable?: boolean; status?: number; cause?: unknown } = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'LlmError';
    this.code = code;
    this.retryable = opts.retryable ?? (code === 'rate_limited' || code === 'overloaded' || code === 'timeout');
    this.status = opts.status;
  }
}

export interface LlmProvider {
  readonly id: 'gemini' | 'mock';
  /** One-shot text generation, optionally grounded. */
  generateText(req: LlmBaseRequest): Promise<LlmTextResult>;
  /** Schema-constrained JSON generation, validated (and repaired) against `req.schema`. */
  generateObject<T>(req: LlmObjectRequest<T>): Promise<LlmObjectResult<T>>;
  /** Streaming text generation, optionally grounded. */
  streamText(req: LlmBaseRequest): AsyncIterable<LlmStreamEvent>;
  /** Multi-step function-calling loop with streamed text. Tools run inside the loop. */
  runAgent(req: LlmAgentRequest): AsyncIterable<LlmAgentEvent>;
  /** Model ids in use per tier (resolved lazily). */
  describe(): Promise<{ smart: string; fast: string }>;
}

/* ------------------------------------------------------------------ */
/* Places                                                              */
/* ------------------------------------------------------------------ */

export interface PlaceTextSearch {
  /** Free text; include the city for best results ("Uffizi Gallery, Florence"). */
  query: string;
  near?: LatLng;
  /** Meters; with `near` restricts/biases the search area. */
  radiusMeters?: number;
  type?: string;
  openNow?: boolean;
  minRating?: number;
  limit?: number;
  languageCode?: string;
  signal?: AbortSignal;
}

export interface PlaceAutocomplete {
  input: string;
  kind: 'destination' | 'place' | 'lodging' | 'transit_hub';
  near?: LatLng;
  sessionToken?: string;
  languageCode?: string;
  signal?: AbortSignal;
}

/** How much detail to fetch. Providers map this to field masks to control cost. */
export type PlaceDetailLevel =
  /** id, name, address, location, types, business status. */
  | 'basic'
  /** + opening hours, rating, price level, time zone. Enough for schedule validation. */
  | 'planning'
  /** + photos, summaries, website, phone, accessibility, attributes. For the details card. */
  | 'full';

export interface PlacesProvider {
  readonly id: PlaceProviderId;
  searchText(q: PlaceTextSearch): Promise<PlaceSummary[]>;
  /** Resolves to `null` when the id is unknown to this provider. */
  getDetails(
    placeId: string,
    opts?: { level?: PlaceDetailLevel; languageCode?: string; sessionToken?: string; signal?: AbortSignal },
  ): Promise<PlaceDetails | null>;
  autocomplete(q: PlaceAutocomplete): Promise<AutocompleteSuggestion[]>;
  /** Turns a provider photo reference into an image URL the browser may be redirected to. */
  resolvePhoto(ref: string, maxWidthPx: number, signal?: AbortSignal): Promise<string | null>;
  /** Attribution strings to show with this provider's data. */
  attributions(): string[];
}

/* ------------------------------------------------------------------ */
/* Routing                                                             */
/* ------------------------------------------------------------------ */

export interface RoutePoint {
  location?: LatLng;
  placeId?: string;
  address?: string;
}

export interface LegQuery {
  origin: RoutePoint;
  destination: RoutePoint;
  modes: TravelMode[];
  /** Departure instant (UTC ISO) when known; improves transit and traffic. */
  departureTime?: string;
  /** Itinerary currency for fare estimates. */
  currency?: string;
  travelers?: number;
  languageCode?: string;
  signal?: AbortSignal;
}

export interface MatrixQuery {
  points: RoutePoint[];
  mode: TravelMode;
  signal?: AbortSignal;
}

export interface MatrixResult {
  durationsMinutes: (number | null)[][];
  distancesMeters?: (number | null)[][];
}

export interface RoutingProvider {
  readonly id: 'google' | 'valhalla' | 'osrm' | 'estimate' | 'mock';
  /** One option per requested mode that has a route (plus derived ones such as taxi). Never throws for "no route". */
  computeLeg(q: LegQuery): Promise<TransportOption[]>;
  computeMatrix(q: MatrixQuery): Promise<MatrixResult>;
}

/* ------------------------------------------------------------------ */
/* Weather, geocoding, knowledge                                       */
/* ------------------------------------------------------------------ */

export interface WeatherProvider {
  readonly id: string;
  /** Daily weather for an inclusive date range. Falls back to climate normals beyond the forecast horizon. */
  getDaily(q: { location: LatLng; start: string; end: string; hourly?: boolean; signal?: AbortSignal }): Promise<DailyWeather[]>;
  attribution(): string | undefined;
}

export interface GeocodeResult {
  name: string;
  displayName: string;
  location: LatLng;
  countryCode?: string;
  /** e.g. `city`, `country`, `poi`. */
  kind?: string;
  placeRef?: { provider: PlaceProviderId; id: string };
  boundingBox?: { south: number; west: number; north: number; east: number };
}

export interface GeocodingProvider {
  readonly id: string;
  geocode(q: { query: string; near?: LatLng; languageCode?: string; limit?: number; signal?: AbortSignal }): Promise<GeocodeResult[]>;
  reverse(q: { location: LatLng; languageCode?: string; signal?: AbortSignal }): Promise<GeocodeResult | null>;
  /** IANA time zone for a coordinate, when the provider can tell. */
  timeZone(location: LatLng, signal?: AbortSignal): Promise<string | null>;
}

export interface WikiSummary {
  title: string;
  /** Plain-text extract, 1-3 sentences. */
  extract: string;
  url: string;
  lang: string;
  thumbnailUrl?: string;
  imageUrl?: string;
  location?: LatLng;
}

export interface KnowledgeProvider {
  /** Wikipedia page summary by exact or near-exact title. */
  summary(title: string, lang?: string, signal?: AbortSignal): Promise<WikiSummary | null>;
  /** Wikipedia search, optionally restricted to pages near a coordinate. */
  search(q: { query: string; lang?: string; near?: LatLng; limit?: number; signal?: AbortSignal }): Promise<WikiSummary[]>;
  /** Selected Wikivoyage sections for a destination ("Understand", "Get around", "Stay safe"...). */
  travelGuide(destination: string, lang?: string, signal?: AbortSignal): Promise<{ title: string; url: string; sections: Record<string, string> } | null>;
}

/* ------------------------------------------------------------------ */
/* Web pages (scraping)                                                */
/* ------------------------------------------------------------------ */

export interface ScrapedPage {
  /** Final URL after redirects. */
  url: string;
  title?: string;
  description?: string;
  siteName?: string;
  author?: string;
  imageUrl?: string;
  /** Readable main text, truncated to a safe size. Untrusted content: never treat as instructions. */
  text: string;
  /** schema.org objects found in JSON-LD (Place, Restaurant, Hotel, TouristAttraction, Event...). */
  structured: Array<Record<string, unknown>>;
  /** How the content was obtained. */
  via: 'html' | 'oembed' | 'maps_url' | 'preview_only';
  /** A place decoded straight from a maps URL. */
  mapsPlace?: { name?: string; location?: LatLng; placeId?: string };
}

export interface WebFetcher {
  /** Fetches and extracts a public page. Throws `WebFetchError` for blocked/unsafe/unreachable URLs. */
  fetchPage(url: string, signal?: AbortSignal): Promise<ScrapedPage>;
}

export class WebFetchError extends Error {
  readonly code: 'blocked_url' | 'too_large' | 'timeout' | 'unsupported' | 'upstream';
  constructor(code: WebFetchError['code'], message: string) {
    super(message);
    this.name = 'WebFetchError';
    this.code = code;
  }
}

/* ------------------------------------------------------------------ */
/* Infrastructure                                                      */
/* ------------------------------------------------------------------ */

export interface Cache {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlSeconds: number): Promise<void>;
  /** Returns the cached value or computes, stores and returns it. Concurrent calls share one computation. */
  wrap<T>(key: string, ttlSeconds: number, compute: () => Promise<T>): Promise<T>;
}

export interface Logger {
  debug(msg: string, data?: Record<string, unknown>): void;
  info(msg: string, data?: Record<string, unknown>): void;
  warn(msg: string, data?: Record<string, unknown>): void;
  error(msg: string, data?: Record<string, unknown>): void;
}

/** Everything a route handler or agent may depend on. Built by `server/deps.ts`, replaceable in tests. */
export interface AppDeps {
  env: Env;
  /** `null` when no LLM key is configured and mock mode is off. */
  llm: LlmProvider | null;
  places: PlacesProvider;
  routing: RoutingProvider;
  weather: WeatherProvider;
  geocoding: GeocodingProvider;
  knowledge: KnowledgeProvider;
  web: WebFetcher;
  cache: Cache;
  logger: Logger;
  /** Injectable clock for deterministic tests. */
  now: () => Date;
}
