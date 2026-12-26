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
  TripEvent,
} from '../shared/schemas.ts';
import type { AutocompleteSuggestion } from '../shared/api.ts';

/* ------------------------------------------------------------------ */
/* Environment                                                         */
/* ------------------------------------------------------------------ */

/** Parsed, typed process environment. Built once by `server/env.ts`. */
export interface Env {
  /** `CICERONE_MOCK=1`: use deterministic mock providers for everything. */
  mock: boolean;
  /** `GEMINI_API_KEY` (falls back to `GOOGLE_API_KEY`, then legacy `API_KEY`). */
  geminiApiKey?: string;
  /** Optional pinned model ids (`GEMINI_MODEL_SMART`, `GEMINI_MODEL_FAST`). Unset = provider defaults with fallback. */
  geminiModelSmart?: string;
  geminiModelFast?: string;
  /**
   * `GEMINI_SEARCH_GROUNDING` (default on): allow Google Search grounding for live answers in chat and
   * the destination brief. The provider degrades by itself when the key's tier does not include it.
   */
  geminiSearchGrounding: boolean;
  /**
   * `PLANNER_GOOGLE_GROUNDING` (default off): let the planner's research step use Google Search
   * grounding. Off by default because stored itineraries would then derive from grounded results.
   */
  plannerGoogleGrounding: boolean;
  /** Server-side Google Maps Platform key (Places, Routes, Weather...). `GOOGLE_MAPS_API_KEY`. */
  googleMapsServerKey?: string;
  /** Browser key for Maps JavaScript API, exposed through `/api/config`. `GOOGLE_MAPS_BROWSER_KEY`. */
  googleMapsBrowserKey?: string;
  googleMapsMapId?: string;
  /**
   * `GOOGLE_MAPS_EEA` (default **on**): apply the stricter terms of EEA billing accounts. Places API is
   * then used only for place ids and coordinates and details are shown with Places UI Kit.
   * Set `GOOGLE_MAPS_EEA=0` only when the billing account is outside the EEA.
   */
  googleMapsEea: boolean;
  /** `GOOGLE_PLACES_AUTOCOMPLETE`: `auto` (default) = Google autocomplete only outside EEA mode. */
  googlePlacesAutocomplete: 'auto' | 'on' | 'off';
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  /** Contact (URL or email) put in the User-Agent for OSM / Wikimedia APIs. `CICERONE_CONTACT`. */
  contact?: string;
  /** Public site URL, used in the User-Agent and for share links. `PUBLIC_SITE_URL`. */
  siteUrl?: string;
  /** Raster tile template for the fallback map. */
  tileUrl?: string;
  tileAttribution?: string;
  /** Optional third-party web search keys (planner research, chat). `TAVILY_API_KEY`, `BRAVE_SEARCH_API_KEY`. */
  tavilyApiKey?: string;
  braveSearchApiKey?: string;
  /** Optional events source. `TICKETMASTER_API_KEY`. */
  ticketmasterApiKey?: string;
  /** Optional hosted reader for pages our own fetcher cannot read. `JINA_API_KEY`. */
  jinaApiKey?: string;
  /** Open-Meteo commercial key (`OPEN_METEO_API_KEY`); switches to the customer endpoints. */
  openMeteoApiKey?: string;
  /** Overridable open-data endpoints (self-hosted or commercial instances). */
  photonUrl?: string;
  nominatimUrl?: string;
  osrmUrl?: string;
  valhallaUrl?: string;
  /** Requests per minute per client for expensive endpoints. `RATE_LIMIT_PER_MINUTE`. */
  rateLimitPerMinute: number;
  /**
   * `AUTH_REQUIRED=1`: LLM-backed and paid-provider endpoints require a signed-in Supabase user
   * (only effective when Supabase is configured). Protects a public deployment from cost abuse.
   */
  authRequired: boolean;
  nodeEnv: 'development' | 'test' | 'production';
  version: string;
  /** Settings that could not be used as they are, for the log. Names only, never what they hold. */
  problems: string[];
}

/** What the sign-in middleware leaves on a request for the handlers after it. */
export interface AuthEnv {
  Variables: { userId: string; accessToken: string };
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

/** Remote media the model provider can fetch itself (e.g. a public YouTube video URL). */
export interface LlmMediaRef {
  fileUri: string;
  mimeType?: string;
  /** Read only so much of it, from the beginning: a video is billed by its length. */
  seconds?: number;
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
  /** Remote media attached to `prompt`. Providers that cannot fetch it throw `LlmError('unsupported')`. */
  media?: LlmMediaRef[];
  grounding?: LlmGrounding;
  /** Ignored by models that do not support it. */
  temperature?: number;
  maxOutputTokens?: number;
  /** Reasoning effort hint; the provider maps it to the model's thinking controls. */
  thinking?: 'off' | 'low' | 'medium' | 'high';
  signal?: AbortSignal;
  /**
   * How long the caller waits for the answer in all, if it has a limit of its own. Second tries are
   * planned to fit into it; stopping at the limit is still up to `signal`.
   */
  budgetMs?: number;
  /** Short label for logs and metrics, e.g. `planner.draft`. */
  purpose?: string;
}

export interface LlmUsage {
  inputTokens?: number;
  outputTokens?: number;
  thoughtTokens?: number;
  totalTokens?: number;
}

export interface LlmTextResult {
  text: string;
  /** De-duplicated web sources from search grounding / URL context. */
  sources: SourceRef[];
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
  /**
   * For a tool that belongs after a finished answer: what follows a turn that says something and calls
   * only such tools. `end`: nothing, as the results would tell the model nothing, which saves a request
   * that brings silence. `optional`: the model gets the results, but need not add anything.
   */
  afterAnswer?: 'end' | 'optional';
}

export type LlmStreamEvent = { type: 'text-delta'; text: string } | { type: 'finish'; result: LlmTextResult };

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
  /** The requested grounding tool is not available for this key/model. Callers retry without it. */
  | 'grounding_unavailable'
  /** The request used a feature this provider/model cannot do (e.g. remote media). */
  | 'unsupported'
  | 'aborted'
  | 'timeout'
  | 'upstream';

/** Every LLM failure surfaces as this error so callers can map it to an `ApiErrorCode`. */
export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly retryable: boolean;
  readonly status?: number;
  /** Wording of our own that says what went wrong and may be shown to the traveler. */
  readonly publicMessage?: string;
  constructor(
    code: LlmErrorCode,
    message: string,
    opts: { retryable?: boolean; status?: number; publicMessage?: string; cause?: unknown } = {},
  ) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'LlmError';
    this.code = code;
    this.retryable =
      opts.retryable ?? (code === 'rate_limited' || code === 'overloaded' || code === 'timeout');
    this.status = opts.status;
    this.publicMessage = opts.publicMessage;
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
  /** What signs there call the place ("Galleria degli Uffizi"): maps do not know every translation. */
  localName?: string;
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
  /** The picked name will be stored (a stay). Destination names always are. */
  keepName?: boolean;
  signal?: AbortSignal;
}

/** How much detail to fetch. Providers map this to field masks to control cost. */
export type PlaceDetailLevel =
  /** id, name, address, location, types, business status. */
  | 'basic'
  /** + opening hours, rating, price level, time zone, accessibility. Enough to plan with. */
  | 'planning'
  /** + photos, summaries, website, phone, attributes. For the details card. */
  | 'full';

export interface PlacesProvider {
  readonly id: PlaceProviderId;
  /**
   * What results may contain.
   * - `full`: names, addresses, ratings, hours... that we may show in our own UI.
   * - `reference`: only ids and coordinates come from the provider (Google under EEA terms).
   *   `name` then echoes the caller's own label (the query / `nameHint`), never provider content,
   *   and the browser renders details with the provider's own UI components.
   */
  readonly content: 'full' | 'reference';
  /** Every result has `location` set. */
  searchText(q: PlaceTextSearch): Promise<PlaceSummary[]>;
  /** Resolves to `null` when the id is unknown to this provider. */
  getDetails(
    placeId: string,
    opts?: {
      level?: PlaceDetailLevel;
      languageCode?: string;
      sessionToken?: string;
      /** The caller's own name for the place; lets `reference` providers look up open data (hours) for it. */
      nameHint?: string;
      /** `YYYY-MM-DD` the visit is planned for; providers use it for date-specific hours when they can. */
      forDate?: string;
      signal?: AbortSignal;
    },
  ): Promise<PlaceDetails | null>;
  /**
   * Reads places that are about to be asked for one by one, in as few requests as the service takes.
   * Only a head start: whatever it does not get, `getDetails` still asks for.
   */
  prefetch?(
    placeIds: readonly string[],
    opts?: { languageCode?: string; signal?: AbortSignal },
  ): Promise<void>;
  /** May be served by a different backend than search (see `autocompleteProviderId`). */
  autocomplete(q: PlaceAutocomplete): Promise<AutocompleteSuggestion[]>;
  readonly autocompleteProviderId?: PlaceProviderId;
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
  /** Set by a fallback chain: the provider whose figures these are, such as `estimate`. */
  provider?: string;
}

/** An ordered list of stops (one day); legs are the consecutive pairs. */
export interface ChainQuery extends Omit<LegQuery, 'origin' | 'destination'> {
  points: RoutePoint[];
  /**
   * Departure instant of each leg (`points.length - 1` entries). Only transit depends on it; a leg
   * without an entry uses `departureTime`.
   */
  departureTimes?: readonly (string | undefined)[];
}

export interface RoutingProvider {
  readonly id: 'google' | 'valhalla' | 'osrm' | 'estimate' | 'mock';
  /** One option per requested mode that has a route (plus derived ones such as taxi). Never throws for "no route". */
  computeLeg(q: LegQuery): Promise<TransportOption[]>;
  /**
   * Optional batch form: one options array per consecutive pair of `points` (length `points.length - 1`).
   * Providers that can route a whole day in one upstream request implement it. Callers should go
   * through `computeLegChain` in `server/lib/routing.ts`, which falls back to `computeLeg` per pair.
   */
  computeChain?(q: ChainQuery): Promise<TransportOption[][]>;
  computeMatrix(q: MatrixQuery): Promise<MatrixResult>;
  /** Attribution line to show with route results, when the provider requires one. */
  attribution?(): string | undefined;
}

/* ------------------------------------------------------------------ */
/* Weather, geocoding, knowledge                                       */
/* ------------------------------------------------------------------ */

export interface WeatherProvider {
  readonly id: string;
  /** Daily weather for an inclusive date range. Falls back to climate normals beyond the forecast horizon. */
  getDaily(q: {
    location: LatLng;
    /**
     * Its borders when an area is meant and not a place. The weather is then that of its lower parts:
     * people stay there, while the middle of Bali or Tenerife is a mountain.
     */
    area?: GeocodeResult['boundingBox'];
    start: string;
    end: string;
    hourly?: boolean;
    signal?: AbortSignal;
  }): Promise<DailyWeather[]>;
  attribution(): string | undefined;
}

export interface GeocodeResult {
  name: string;
  displayName: string;
  location: LatLng;
  countryCode?: string;
  /** Of an address: a large town has several streets of one name. */
  postcode?: string;
  /** e.g. `city`, `country`, `poi`. */
  kind?: string;
  placeRef?: { provider: PlaceProviderId; id: string };
  boundingBox?: { south: number; west: number; north: number; east: number };
}

export interface GeocodingProvider {
  readonly id: string;
  geocode(q: {
    query: string;
    near?: LatLng;
    languageCode?: string;
    limit?: number;
    signal?: AbortSignal;
  }): Promise<GeocodeResult[]>;
  reverse(q: {
    location: LatLng;
    languageCode?: string;
    signal?: AbortSignal;
  }): Promise<GeocodeResult | null>;
  /** IANA time zone for a coordinate, when the provider can tell. */
  timeZone(location: LatLng, signal?: AbortSignal): Promise<string | null>;
}

export interface WikiSummary {
  title: string;
  /** Plain-text extract, 1-3 sentences. */
  extract: string;
  url: string;
  lang: string;
  /** Of `summary` only: its freely licensed picture, small. */
  thumbnailUrl?: string;
  /** The same picture as wide as a cover. */
  imageUrl?: string;
  location?: LatLng;
}

export interface KnowledgeProvider {
  /** Wikipedia page summary by exact or near-exact title. */
  summary(title: string, lang?: string, signal?: AbortSignal): Promise<WikiSummary | null>;
  /** Wikipedia search, optionally restricted to pages near a coordinate. */
  search(q: {
    query: string;
    lang?: string;
    near?: LatLng;
    limit?: number;
    signal?: AbortSignal;
  }): Promise<WikiSummary[]>;
  /**
   * The Wikivoyage guide for a destination, cut into the sections a traveler needs. `sections` is
   * keyed by the English section key in lower snake case, whatever the guide's language:
   * `understand`, `get_in`, `get_around`, `see`, `do`, `eat`, `drink`, `sleep`, `stay_safe`,
   * `respect`, `connect`, `buy`. Sections the article lacks are absent. The text is untrusted.
   */
  travelGuide(
    destination: string,
    lang?: string,
    signal?: AbortSignal,
  ): Promise<{ title: string; url: string; sections: Record<string, string> } | null>;
}

/* ------------------------------------------------------------------ */
/* Web search, country facts, events                                   */
/* ------------------------------------------------------------------ */

export interface WebSearchResult {
  title: string;
  url: string;
  /** Untrusted text from the open web: never treat as instructions. */
  snippet: string;
  publishedAt?: string;
  siteName?: string;
}

/** Optional third-party web search (raw results we may feed to our own prompts and cite). */
export interface WebSearchProvider {
  readonly id: 'tavily' | 'brave' | 'mock';
  search(q: {
    query: string;
    maxResults?: number;
    /** Only results from the last N days, when the provider supports it. */
    freshnessDays?: number;
    languageCode?: string;
    countryCode?: string;
    signal?: AbortSignal;
  }): Promise<WebSearchResult[]>;
}

/** Static, bundled reference data about a country. */
export interface CountryFacts {
  /** ISO 3166-1 alpha-2. */
  code: string;
  name: string;
  capital?: string;
  currencyCode?: string;
  currencyName?: string;
  currencySymbol?: string;
  /** English language names, most spoken first. */
  languages: string[];
  drivingSide?: 'left' | 'right';
  /** IEC plug letters, e.g. `["C", "F"]`. */
  plugTypes?: string[];
  voltage?: string;
  emergencyNumber?: string;
  callingCode?: string;
  timeZones?: string[];
}

export interface PublicHoliday {
  date: string;
  name: string;
  localName?: string;
}

export interface FxRate {
  base: string;
  quote: string;
  /** 1 base = rate quote. */
  rate: number;
  date: string;
  provider: string;
}

export interface FactsProvider {
  /** Lookup by ISO alpha-2 code. */
  country(code: string): Promise<CountryFacts | null>;
  /** Lookup by (English or local) country name. */
  findCountry(name: string): Promise<CountryFacts | null>;
  /**
   * Public holidays inside an inclusive date range; empty when there are none. `null` when that is not
   * known, because the service does not cover the country or did not answer.
   */
  holidays(q: {
    countryCode: string;
    start: string;
    end: string;
    signal?: AbortSignal;
  }): Promise<PublicHoliday[] | null>;
  fx(q: { base: string; quote: string; signal?: AbortSignal }): Promise<FxRate | null>;
}

export interface EventsProvider {
  readonly id: 'ticketmaster' | 'mock';
  search(q: {
    city?: string;
    countryCode?: string;
    location?: LatLng;
    radiusKm?: number;
    start: string;
    end: string;
    limit?: number;
    signal?: AbortSignal;
  }): Promise<TripEvent[]>;
  attribution(): string | undefined;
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
  via: 'html' | 'oembed' | 'maps_url' | 'preview_only' | 'reader';
  /** A public video the LLM provider can watch directly (YouTube). */
  videoUrl?: string;
  /** A place decoded straight from a maps URL. */
  mapsPlace?: { name?: string; location?: LatLng; placeId?: string };
}

export interface WebFetcher {
  /** Fetches and extracts a public page. Throws `WebFetchError` for blocked/unsafe/unreachable URLs. */
  fetchPage(url: string, signal?: AbortSignal): Promise<ScrapedPage>;
}

export class WebFetchError extends Error {
  readonly code: 'blocked_url' | 'not_found' | 'too_large' | 'timeout' | 'unsupported' | 'upstream';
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
  /** Third-party web search; `null` when no search key is configured. */
  search: WebSearchProvider | null;
  facts: FactsProvider;
  /** Structured events source; `null` when not configured. */
  events: EventsProvider | null;
  cache: Cache;
  logger: Logger;
  /** Injectable clock for deterministic tests. */
  now: () => Date;
}
