/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * HTTP contract between the browser and the Cicerone server.
 *
 * - Every endpoint lives under `/api`.
 * - JSON endpoints answer `200` with the documented body or an error status with `ApiErrorBody`.
 * - Streaming endpoints answer `200 text/event-stream`; each SSE `data:` line is one JSON-encoded
 *   event from the documented union (`PlanStreamEvent`, `ChatStreamEvent`). Errors that happen after
 *   the stream started are delivered as an `error` event, then the stream closes.
 * - Request bodies are validated with these schemas on the server; the client reuses the inferred types.
 */

import { z } from 'zod';
import {
  ActivityWarningSchema,
  ChatMessageSchema,
  DailyWeatherSchema,
  DateSchema,
  DestinationBriefSchema,
  DestinationIdeaSchema,
  ItinerarySchema,
  LatLngSchema,
  PlaceDetailsSchema,
  PlaceProviderIdSchema,
  PlaceRefSchema,
  PlaceSummarySchema,
  SourceRefSchema,
  TimeSchema,
  TransportOptionSchema,
  TravelModeSchema,
  TripInputSchema,
  TripLogisticsSchema,
  WishlistItemSchema,
} from './schemas.ts';
import { MemoryItemSchema, PreferenceSignalSchema, TravelerProfileSchema } from './profile.ts';
import { ProposedChangeSchema } from './ops.ts';

/* ------------------------------------------------------------------ */
/* Paths                                                               */
/* ------------------------------------------------------------------ */

export const API_PATHS = {
  health: '/api/health',
  config: '/api/config',
  tripsGenerate: '/api/trips/generate',
  tripsRefine: '/api/trips/refine',
  tripsVerify: '/api/trips/verify',
  tripsAlternatives: '/api/trips/alternatives',
  tripsParse: '/api/trips/parse',
  chat: '/api/chat',
  placesAutocomplete: '/api/places/autocomplete',
  placesSearch: '/api/places/search',
  placesDetails: '/api/places/details',
  placesPhoto: '/api/places/photo',
  routesLegs: '/api/routes/legs',
  routesMatrix: '/api/routes/matrix',
  weather: '/api/weather',
  importUrl: '/api/import/url',
  importText: '/api/import/text',
  importImage: '/api/import/image',
  importBooking: '/api/import/booking',
  destinationBrief: '/api/destination/brief',
  inspire: '/api/inspire',
  fx: '/api/fx',
  profileLearn: '/api/profile/learn',
} as const;

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

export const ApiErrorCodeSchema = z.enum([
  'bad_request',
  'unauthorized',
  'not_found',
  'rate_limited',
  'too_large',
  'blocked_url',
  'llm_not_configured',
  'provider_unavailable',
  'upstream_error',
  'invalid_model_output',
  'timeout',
  'aborted',
  'internal',
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export const ApiErrorBodySchema = z.object({
  error: z.object({
    code: ApiErrorCodeSchema,
    /** Safe to show to the user. */
    message: z.string(),
    retryable: z.boolean().default(false),
    details: z.unknown().optional(),
  }),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBodySchema>;

/* ------------------------------------------------------------------ */
/* GET /api/config                                                     */
/* ------------------------------------------------------------------ */

/** Public runtime configuration. Contains only values that are safe to expose to browsers. */
export const PublicConfigSchema = z.object({
  /** `mock` = server runs with deterministic fake providers (demo / tests). */
  mode: z.enum(['live', 'mock']),
  version: z.string(),
  features: z.object({
    /** A Gemini key is configured: generation, refine, chat, imports work. */
    llm: z.boolean(),
    /** Server-side Google Maps Platform key: verified places, real routes. */
    googlePlaces: z.boolean(),
    googleRoutes: z.boolean(),
    googleWeather: z.boolean(),
    /** Browser key present: the Google map and Places UI can be shown. */
    googleMapsJs: z.boolean(),
    supabase: z.boolean(),
    /** Live web answers are available (Google Search grounding and/or a search API key). */
    webSearch: z.boolean().default(false),
    /** A structured events source is configured. */
    events: z.boolean().default(false),
    /** Planning, chat and imports need a signed-in user on this deployment. */
    authRequired: z.boolean().default(false),
  }),
  /**
   * How place details are shown.
   * - `api`: our own cards, filled from `/api/places/details`.
   * - `google_ui_kit`: Google's Places UI Kit elements render the details; the server only returns
   *   place ids and coordinates for Google places (required for EEA billing accounts).
   */
  placeDetailsUi: z.enum(['api', 'google_ui_kit']).default('api'),
  googleMaps: z
    .object({
      browserKey: z.string(),
      mapId: z.string().optional(),
      /** True when the billing account is in the EEA (stricter Places display rules). */
      eea: z.boolean().optional(),
    })
    .optional(),
  supabase: z.object({ url: z.string(), anonKey: z.string() }).optional(),
  /** Raster tile template + attribution for the OpenStreetMap fallback map. */
  tiles: z.object({ url: z.string(), attribution: z.string() }).optional(),
  providers: z
    .object({
      places: PlaceProviderIdSchema,
      /** Provider answering `/api/places/autocomplete` (may differ from `places`). */
      autocomplete: PlaceProviderIdSchema.optional(),
      routing: z.string(),
      weather: z.string(),
      search: z.string().optional(),
    })
    .optional(),
  /**
   * Credits that the active data providers require (places, routes, weather, place names, events).
   * The app shows them where that data is shown and in its footer. Map tiles carry their own.
   */
  attributions: z.array(z.string()).optional(),
  /** Public site URL (share links, canonical). */
  siteUrl: z.string().optional(),
});
export type PublicConfig = z.infer<typeof PublicConfigSchema>;

/* ------------------------------------------------------------------ */
/* Grounding attribution (display duties for Google-grounded answers)  */
/* ------------------------------------------------------------------ */

export const GroundingInfoSchema = z.object({
  sources: z.array(SourceRefSchema).default([]),
  /** Google Search queries the model ran. */
  searchQueries: z.array(z.string()).optional(),
  /**
   * HTML snippet for Google "Search Suggestions". When present it must be rendered as provided
   * (sandboxed) next to the grounded answer.
   */
  searchEntryPointHtml: z.string().optional(),
});
export type GroundingInfo = z.infer<typeof GroundingInfoSchema>;

/**
 * An answer produced with Google Search grounding. Display duties: show `text` as returned (do not
 * rewrite, merge or translate it), always together with its sources and the Search Suggestions.
 * It is view-time content: never copy it into a stored itinerary, and do not keep it for more than
 * a session outside of chat history.
 */
export const GroundedAnswerSchema = z.object({
  text: z.string(),
  grounding: GroundingInfoSchema,
  generatedAt: z.string(),
  /** What was asked, for the block heading. */
  query: z.string().optional(),
});
export type GroundedAnswer = z.infer<typeof GroundedAnswerSchema>;

/* ------------------------------------------------------------------ */
/* Planning: POST /api/trips/generate, /api/trips/refine (SSE)         */
/* ------------------------------------------------------------------ */

export const GenerateRequestSchema = z.object({
  input: TripInputSchema,
  profile: TravelerProfileSchema.optional(),
});
export type GenerateRequest = z.infer<typeof GenerateRequestSchema>;

export const RefineRequestSchema = z.object({
  itinerary: ItinerarySchema,
  /** What the traveler wants changed, in their own words. */
  instruction: z.string().min(1).max(2000),
  profile: TravelerProfileSchema.optional(),
  /** Restrict changes to one day. */
  dayNumber: z.number().int().min(1).optional(),
  /**
   * `replan_from_now`: keep everything before `now` untouched and reshuffle the rest of that day.
   */
  mode: z.enum(['refine', 'replan_from_now']).default('refine'),
  now: z.object({ date: DateSchema, time: TimeSchema, location: LatLngSchema.optional() }).optional(),
});
export type RefineRequest = z.infer<typeof RefineRequestSchema>;

export const PlanStageSchema = z.enum([
  'research',
  'candidates',
  'draft',
  'verify',
  'routes',
  'schedule',
  'finalize',
]);
export type PlanStage = z.infer<typeof PlanStageSchema>;

export const PlanStreamEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('stage'),
    stage: PlanStageSchema,
    status: z.enum(['start', 'done', 'skipped']),
    /** Human readable, narrates real work: "Checking opening hours for 14 places". */
    message: z.string().optional(),
  }),
  /** Free-form progress line inside the current stage. */
  z.object({
    type: z.literal('progress'),
    message: z.string(),
    /** How much of the stage is behind it, from 0 to 1, when that can be told. */
    done: z.number().min(0).max(1).optional().catch(undefined),
  }),
  /** Early skeleton so the UI can show day titles before verification finishes. */
  z.object({
    type: z.literal('outline'),
    title: z.string().optional(),
    days: z.array(z.object({ dayNumber: z.number().int(), date: DateSchema, title: z.string().optional() })),
  }),
  z.object({
    type: z.literal('result'),
    itinerary: ItinerarySchema,
    /** Short human summary of what changed (refine) or notable decisions (generate). */
    changeSummary: z.string().optional(),
    /** Trip-level issues that are not attached to a single activity. */
    warnings: z.array(ActivityWarningSchema).optional(),
    grounding: GroundingInfoSchema.optional(),
  }),
  z.object({
    type: z.literal('error'),
    code: ApiErrorCodeSchema,
    message: z.string(),
    retryable: z.boolean().default(false),
  }),
]);
export type PlanStreamEvent = z.infer<typeof PlanStreamEventSchema>;

/* ------------------------------------------------------------------ */
/* POST /api/trips/verify : re-check places, hours and feasibility     */
/* ------------------------------------------------------------------ */

export const VerifyRequestSchema = z.object({
  itinerary: ItinerarySchema,
  /** Only these stops are looked up and reported; the rest of the trip is context. Default all. */
  activityIds: z.array(z.string()).max(1000).optional(),
  /** With `activityIds`: look for the stay as well. Without them that is always done. */
  stay: z.boolean().optional(),
});
export type VerifyRequest = z.infer<typeof VerifyRequestSchema>;

export const ActivityCheckSchema = z.object({
  activityId: z.string(),
  verification: z.enum(['verified', 'unverified', 'ambiguous']),
  /** Replaces the activity's warnings. */
  warnings: z.array(ActivityWarningSchema),
  place: PlaceRefSchema.optional(),
  coordinates: LatLngSchema.optional(),
  googleMapsUrl: z.string().optional(),
  /** Opening status for the scheduled slot, when hours are known. */
  openAtScheduledTime: z.boolean().optional(),
  /** e.g. "Tue 09:00-19:00". */
  hoursForDay: z.string().optional(),
});
export type ActivityCheck = z.infer<typeof ActivityCheckSchema>;

export const VerifyResponseSchema = z.object({
  checks: z.array(ActivityCheckSchema),
  tripWarnings: z.array(ActivityWarningSchema).default([]),
  checkedAt: z.string(),
  /** Set only when every place in the trip was looked up in this run: copy to `itinerary.verifiedAt`. */
  verifiedAt: z.string().optional(),
  /**
   * Where the stay is, as read or found in this run: copy to `itinerary.logistics.accommodation`,
   * with the place it was found to be.
   */
  stayCoordinates: LatLngSchema.optional(),
  stayPlace: PlaceRefSchema.optional(),
  provider: z.string(),
});
export type VerifyResponse = z.infer<typeof VerifyResponseSchema>;

/* ------------------------------------------------------------------ */
/* POST /api/trips/alternatives : swap suggestions for one stop        */
/* ------------------------------------------------------------------ */

export const AlternativesRequestSchema = z.object({
  itinerary: ItinerarySchema,
  activityId: z.string(),
  profile: TravelerProfileSchema.optional(),
  /** Optional steer: "cheaper", "indoor", "more local". */
  hint: z.string().max(200).optional(),
});
export type AlternativesRequest = z.infer<typeof AlternativesRequestSchema>;

export const AlternativesResponseSchema = z.object({
  alternatives: z.array(ProposedChangeSchema),
});
export type AlternativesResponse = z.infer<typeof AlternativesResponseSchema>;

/* ------------------------------------------------------------------ */
/* POST /api/trips/parse : free text -> draft trip input               */
/* ------------------------------------------------------------------ */

export const ParseTripRequestSchema = z.object({
  /** "5 days in Lisbon in May with my partner, we love food and hate queues". */
  text: z.string().min(1).max(4000),
  /** Today's date in the user's calendar, so relative dates resolve. */
  today: DateSchema.optional(),
  profile: TravelerProfileSchema.optional(),
});
export type ParseTripRequest = z.infer<typeof ParseTripRequestSchema>;

export const ParseTripResponseSchema = z.object({
  draft: TripInputSchema.partial(),
  /** Names of important fields the text did not specify, e.g. `startDate`. */
  missing: z.array(z.string()).default([]),
  /** At most one or two clarifying questions worth asking. */
  questions: z.array(z.string()).default([]),
});
export type ParseTripResponse = z.infer<typeof ParseTripResponseSchema>;

/* ------------------------------------------------------------------ */
/* Chat: POST /api/chat (SSE)                                          */
/* ------------------------------------------------------------------ */

export const ChatRequestSchema = z.object({
  /** Full conversation so far; the last message must be from the user. */
  messages: z.array(ChatMessageSchema).min(1).max(60),
  /** The trip the user is looking at, if any. Enables plan-editing tools. */
  itinerary: ItinerarySchema.optional(),
  profile: TravelerProfileSchema.optional(),
  context: z
    .object({
      selectedDayNumber: z.number().int().min(1).optional(),
      selectedActivityId: z.string().optional(),
      userLocation: LatLngSchema.optional(),
      /** Local date/time at the user's device. */
      today: DateSchema.optional(),
      localTime: TimeSchema.optional(),
    })
    .optional(),
});
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

export const ChatStreamEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), delta: z.string() }),
  /** Tool activity so the UI can narrate what the agent is doing. */
  z.object({
    type: z.literal('tool'),
    id: z.string(),
    name: z.string(),
    status: z.enum(['start', 'done', 'error']),
    /** "Searching places near Trastevere". */
    label: z.string(),
    summary: z.string().optional(),
  }),
  /** Place cards to render under the message. */
  z.object({ type: z.literal('places'), places: z.array(PlaceSummarySchema) }),
  /** A change to the trip the agent proposes. The client previews it and applies on confirmation. */
  z.object({ type: z.literal('proposal'), change: ProposedChangeSchema }),
  /** Durable preferences the agent picked up ("I'm vegetarian"); the client offers to save them. */
  z.object({ type: z.literal('memory'), items: z.array(MemoryItemSchema) }),
  z.object({ type: z.literal('grounding'), grounding: GroundingInfoSchema }),
  /** A live web answer to show verbatim as its own block, with sources and Search Suggestions. */
  z.object({ type: z.literal('grounded'), answer: GroundedAnswerSchema }),
  /** Follow-up prompts the user can tap. */
  z.object({ type: z.literal('suggestions'), prompts: z.array(z.string()).max(4) }),
  z.object({ type: z.literal('done') }),
  z.object({
    type: z.literal('error'),
    code: ApiErrorCodeSchema,
    message: z.string(),
    retryable: z.boolean().default(false),
  }),
]);
export type ChatStreamEvent = z.infer<typeof ChatStreamEventSchema>;

/* ------------------------------------------------------------------ */
/* Places                                                              */
/* ------------------------------------------------------------------ */

/** GET /api/places/autocomplete?q=&kind=&lat=&lng=&session=&lang= */
export const AutocompleteQuerySchema = z.object({
  q: z.string().min(1).max(200),
  /** `destination` = cities/regions/countries, `lodging` = hotels, `transit_hub` = airports/stations. */
  kind: z.enum(['destination', 'place', 'lodging', 'transit_hub']).default('place'),
  lat: z.coerce.number().optional(),
  lng: z.coerce.number().optional(),
  /** Opaque token grouping the keystrokes of one autocomplete session (billing). */
  session: z.string().max(80).optional(),
  lang: z.string().max(12).optional(),
  /**
   * The picked name will be stored: suggest only from a source whose names may be. `destination`
   * names always are.
   */
  keepName: z.enum(['true']).optional(),
});
export type AutocompleteQuery = z.infer<typeof AutocompleteQuerySchema>;

export const AutocompleteSuggestionSchema = z.object({
  provider: PlaceProviderIdSchema,
  placeId: z.string(),
  primaryText: z.string(),
  secondaryText: z.string().optional(),
  types: z.array(z.string()).optional(),
  /** Present when the provider returns coordinates directly (OSM). */
  location: LatLngSchema.optional(),
  countryCode: z.string().optional(),
});
export type AutocompleteSuggestion = z.infer<typeof AutocompleteSuggestionSchema>;

export const AutocompleteResponseSchema = z.object({
  suggestions: z.array(AutocompleteSuggestionSchema),
  provider: PlaceProviderIdSchema,
});
export type AutocompleteResponse = z.infer<typeof AutocompleteResponseSchema>;

/** GET /api/places/search?q=&lat=&lng=&radius=&type=&openNow=&minRating=&limit=&lang= */
export const PlaceSearchQuerySchema = z.object({
  /** Free text ("ramen near Shibuya"). Optional when `type` + location are given (nearby search). */
  q: z.string().max(200).optional(),
  lat: z.coerce.number().optional(),
  lng: z.coerce.number().optional(),
  /** Meters. */
  radius: z.coerce.number().min(50).max(50000).optional(),
  /** Provider place type, e.g. `restaurant`, `museum`, `cafe`. */
  type: z.string().max(60).optional(),
  openNow: z.enum(['true', 'false']).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  limit: z.coerce.number().int().min(1).max(20).default(10),
  lang: z.string().max(12).optional(),
});
export type PlaceSearchQuery = z.infer<typeof PlaceSearchQuerySchema>;

export const PlaceSearchResponseSchema = z.object({
  places: z.array(PlaceSummarySchema),
  provider: PlaceProviderIdSchema,
  attributions: z.array(z.string()).optional(),
});
export type PlaceSearchResponse = z.infer<typeof PlaceSearchResponseSchema>;

/** GET /api/places/details?id=&provider=&lang=&session= */
export const PlaceDetailsQuerySchema = z.object({
  id: z.string().min(1).max(300),
  provider: PlaceProviderIdSchema.optional(),
  lang: z.string().max(12).optional(),
  session: z.string().max(80).optional(),
  /** The caller's own name for the place (our title); helps match open data when the provider returns no names. */
  name: z.string().max(200).optional(),
  /** The planned visit date: opening hours are then given for that day rather than today. */
  forDate: DateSchema.optional(),
});
export type PlaceDetailsQuery = z.infer<typeof PlaceDetailsQuerySchema>;

export const PlaceDetailsResponseSchema = z.object({ place: PlaceDetailsSchema });
export type PlaceDetailsResponse = z.infer<typeof PlaceDetailsResponseSchema>;

/** GET /api/places/photo?ref=&w= -> 302 to the image, or 404. `ref` is provider specific. */
export const PlacePhotoQuerySchema = z.object({
  ref: z.string().min(1).max(600),
  w: z.coerce.number().int().min(64).max(1600).default(640),
});
export type PlacePhotoQuery = z.infer<typeof PlacePhotoQuerySchema>;

/* ------------------------------------------------------------------ */
/* Routing                                                             */
/* ------------------------------------------------------------------ */

export const WaypointSchema = z
  .object({
    location: LatLngSchema.optional(),
    placeId: z.string().optional(),
    address: z.string().optional(),
  })
  .refine(
    (w) => Boolean(w.location || w.placeId || w.address),
    'A waypoint needs a location, placeId or address',
  );
export type Waypoint = z.infer<typeof WaypointSchema>;

/** POST /api/routes/legs : travel options for a batch of origin->destination pairs. */
export const LegsRequestSchema = z.object({
  legs: z
    .array(
      z.object({
        /** Caller-chosen id echoed in the response (usually the origin activity id). */
        id: z.string(),
        origin: WaypointSchema,
        destination: WaypointSchema,
        /** Local departure time; improves transit results. */
        departureTime: TimeSchema.optional(),
      }),
    )
    .min(1)
    .max(40),
  modes: z.array(TravelModeSchema).min(1).max(4).default(['walk', 'transit', 'drive']),
  /** Calendar date of travel (transit schedules). */
  date: DateSchema.optional(),
  /** IANA zone used to turn `date` + `departureTime` into an instant. */
  timeZone: z.string().optional(),
  /** Itinerary currency for cost estimates. */
  currency: z.string().optional(),
  travelers: z.number().int().positive().optional(),
  lang: z.string().max(12).optional(),
});
export type LegsRequest = z.infer<typeof LegsRequestSchema>;

export const LegsResponseSchema = z.object({
  legs: z.array(z.object({ id: z.string(), options: z.array(TransportOptionSchema) })),
  provider: z.string(),
  attribution: z.string().optional(),
});
export type LegsResponse = z.infer<typeof LegsResponseSchema>;

/** POST /api/routes/matrix : durations between all pairs of points for one mode. */
export const MatrixRequestSchema = z.object({
  points: z.array(WaypointSchema).min(2).max(25),
  mode: TravelModeSchema.default('walk'),
});
export type MatrixRequest = z.infer<typeof MatrixRequestSchema>;

export const MatrixResponseSchema = z.object({
  /** `durationsMinutes[i][j]` from point i to point j; `null` when no route exists. */
  durationsMinutes: z.array(z.array(z.number().nullable())),
  distancesMeters: z.array(z.array(z.number().nullable())).optional(),
  provider: z.string(),
});
export type MatrixResponse = z.infer<typeof MatrixResponseSchema>;

/* ------------------------------------------------------------------ */
/* Weather: GET /api/weather?lat=&lng=&start=&end=&hourly=             */
/* ------------------------------------------------------------------ */

export const WeatherQuerySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  start: DateSchema,
  end: DateSchema,
  hourly: z.enum(['true', 'false']).optional(),
});
export type WeatherQuery = z.infer<typeof WeatherQuerySchema>;

export const WeatherResponseSchema = z.object({
  days: z.array(DailyWeatherSchema),
  provider: z.string(),
  attribution: z.string().optional(),
});
export type WeatherResponse = z.infer<typeof WeatherResponseSchema>;

/* ------------------------------------------------------------------ */
/* Imports ("start from anywhere")                                     */
/* ------------------------------------------------------------------ */

const ImportContextSchema = z.object({
  /** Destination of the current trip; biases place matching. */
  destinationHint: z.string().max(200).optional(),
  near: LatLngSchema.optional(),
});

/** POST /api/import/url : scrape a link (blog, TikTok, YouTube, Google Maps...) into wishlist places. */
export const ImportUrlRequestSchema = ImportContextSchema.extend({ url: z.string().url().max(2000) });
export type ImportUrlRequest = z.infer<typeof ImportUrlRequestSchema>;

/**
 * POST /api/import/text : pasted notes, captions, a list of places, or the text of a map file (KML,
 * GPX, GeoJSON, a Google Takeout export, a CSV of saved places). Map files are read by code and only
 * their first entries are imported; of free text, the model reads about the first 28,000 characters.
 */
export const ImportTextRequestSchema = ImportContextSchema.extend({ text: z.string().min(1).max(200_000) });
export type ImportTextRequest = z.infer<typeof ImportTextRequestSchema>;

/**
 * POST /api/import/image : a screenshot or photo. At most 3 MB after base64 decoding: a request body
 * may not exceed 4 MB. The app scales larger pictures down before sending them.
 */
export const ImportImageRequestSchema = ImportContextSchema.extend({
  imageBase64: z.string().min(1).max(4_200_000),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif']),
  fileName: z.string().max(200).optional(),
});
export type ImportImageRequest = z.infer<typeof ImportImageRequestSchema>;

export const ImportResponseSchema = z.object({
  item: WishlistItemSchema,
  /** Notes for the user, e.g. "Could not read the page; used the link preview only". */
  notices: z.array(z.string()).default([]),
});
export type ImportResponse = z.infer<typeof ImportResponseSchema>;

/**
 * POST /api/import/booking : a confirmation email or ticket -> trip logistics. Send the pasted text,
 * a screenshot or PDF page of it (at most 3 MB decoded), or both.
 */
export const ImportBookingRequestSchema = z
  .object({
    text: z.string().max(30000).default(''),
    imageBase64: z.string().max(4_200_000).optional(),
    /** Required with `imageBase64`: PNG, JPEG, WebP, HEIC/HEIF or `application/pdf`. */
    mimeType: z.string().max(40).optional(),
  })
  .refine((request) => request.text.trim() !== '' || Boolean(request.imageBase64), {
    message: 'Paste the confirmation text, or attach a picture or PDF of it.',
    path: ['text'],
  });
export type ImportBookingRequest = z.infer<typeof ImportBookingRequestSchema>;

const BookingSpotSchema = z.object({
  /** Airport, station or terminal name. */
  name: z.string().optional(),
  /** IATA code and the like. */
  code: z.string().optional(),
  city: z.string().optional(),
});

/** One thing a confirmation states. Every value is as printed; nothing is filled in. */
export const ImportBookingItemSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('transport'),
    /** Set on the leg that brings the traveler to the destination, and on the one that leaves it. */
    role: z.enum(['arrival', 'departure']).optional(),
    mode: z.enum(['flight', 'train', 'bus', 'ferry']),
    number: z.string().optional(),
    from: BookingSpotSchema,
    to: BookingSpotSchema,
    departDate: DateSchema.optional(),
    departTime: TimeSchema.optional(),
    arriveDate: DateSchema.optional(),
    arriveTime: TimeSchema.optional(),
  }),
  z.object({
    kind: z.literal('stay'),
    name: z.string().optional(),
    address: z.string().optional(),
    city: z.string().optional(),
    checkIn: DateSchema.optional(),
    checkOut: DateSchema.optional(),
  }),
  z.object({
    kind: z.literal('rental'),
    company: z.string().optional(),
    pickup: z.string().optional(),
    from: DateSchema.optional(),
    to: DateSchema.optional(),
  }),
  z.object({
    kind: z.literal('activity'),
    name: z.string(),
    date: DateSchema.optional(),
    time: TimeSchema.optional(),
  }),
]);
export type ImportBookingItem = z.infer<typeof ImportBookingItemSchema>;

export const ImportBookingResponseSchema = z.object({
  /** Only the parts that were found. */
  logistics: z.object({
    arrival: TripLogisticsSchema.shape.arrival.partial().optional(),
    departure: TripLogisticsSchema.shape.departure.partial().optional(),
    accommodation: TripLogisticsSchema.shape.accommodation.partial().optional(),
  }),
  destination: z.string().optional(),
  startDate: DateSchema.optional(),
  endDate: DateSchema.optional(),
  travelers: z.number().int().positive().optional(),
  /** What kind of document it looked like. */
  kind: z.enum(['flight', 'train', 'bus', 'hotel', 'rental', 'activity', 'mixed', 'unknown']),
  /** Human-readable list of what was extracted, for the confirmation step. */
  found: z.array(z.string()).default([]),
  /** What to check before saving: a cancelled booking, dates that can be read two ways, ... */
  cautions: z.array(z.string()).optional(),
  /** The same findings part by part, for a review that can edit them. Absent when there are none. */
  items: z.array(ImportBookingItemSchema).optional(),
  /** Booking or confirmation code, as printed. */
  bookingReference: z.string().optional(),
});
export type ImportBookingResponse = z.infer<typeof ImportBookingResponseSchema>;

/* ------------------------------------------------------------------ */
/* Destination intelligence                                            */
/* ------------------------------------------------------------------ */

/** POST /api/destination/brief */
export const BriefRequestSchema = z.object({
  destination: z.string().min(1).max(200),
  countryCode: z.string().length(2).optional(),
  location: LatLngSchema.optional(),
  startDate: DateSchema.optional(),
  endDate: DateSchema.optional(),
  homeCurrency: z.string().max(3).optional(),
  /** Traveler nationality / passport country (ISO alpha-2) for the entry note. */
  passportCountry: z.string().length(2).optional(),
  language: z.string().max(12).optional(),
  profile: TravelerProfileSchema.optional(),
  /** Activity titles of the trip, so the packing list can reflect them. */
  activityHints: z.array(z.string()).max(60).optional(),
});
export type BriefRequest = z.infer<typeof BriefRequestSchema>;

export const BriefResponseSchema = z.object({
  /** Storable brief: static country facts, open data and the model's own knowledge. */
  brief: DestinationBriefSchema,
  /**
   * Whether the brief carries the written advice (tips, etiquette, phrases, packing, areas).
   * `unavailable`: only provider facts and an encyclopedia summary came back, because no model is
   * configured or its answer failed; asking again later may fill it in.
   */
  advice: z.enum(['written', 'unavailable']).optional(),
  /** "Live updates" for the trip dates (closures, strikes, events). View-time only, shown verbatim. */
  live: GroundedAnswerSchema.optional(),
  grounding: GroundingInfoSchema.optional(),
});
export type BriefResponse = z.infer<typeof BriefResponseSchema>;

/** POST /api/inspire : "where should I go?" */
export const InspireRequestSchema = z.object({
  /** Free text vibe: "somewhere warm with great food, not too touristy". */
  vibe: z.string().max(500).optional(),
  /** `YYYY-MM` or a start date. */
  when: z.string().max(20).optional(),
  durationDays: z.number().int().min(1).max(30).optional(),
  budgetAmount: z.number().nonnegative().optional(),
  currency: z.string().max(3).optional(),
  origin: z.string().max(120).optional(),
  interests: z.array(z.string()).max(20).optional(),
  profile: TravelerProfileSchema.optional(),
  /** Destinations to leave out (already seen suggestions). */
  exclude: z.array(z.string()).max(30).optional(),
});
export type InspireRequest = z.infer<typeof InspireRequestSchema>;

export const InspireResponseSchema = z.object({
  ideas: z.array(DestinationIdeaSchema),
  grounding: GroundingInfoSchema.optional(),
});
export type InspireResponse = z.infer<typeof InspireResponseSchema>;

/** GET /api/fx?base=EUR&quote=JPY */
export const FxQuerySchema = z.object({
  base: z.string().length(3),
  quote: z.string().length(3),
});
export type FxQuery = z.infer<typeof FxQuerySchema>;

export const FxResponseSchema = z.object({
  base: z.string(),
  quote: z.string(),
  /** 1 base = rate quote. */
  rate: z.number().positive(),
  date: z.string(),
  provider: z.string(),
});
export type FxResponse = z.infer<typeof FxResponseSchema>;

/* ------------------------------------------------------------------ */
/* Personalization: POST /api/profile/learn                            */
/* ------------------------------------------------------------------ */

export const LearnRequestSchema = z.object({
  profile: TravelerProfileSchema,
  signals: z.array(PreferenceSignalSchema).min(1).max(100),
});
export type LearnRequest = z.infer<typeof LearnRequestSchema>;

export const LearnResponseSchema = z.object({
  /** Suggested memories for the user to approve (new or updated versions of existing ones). */
  suggestions: z.array(MemoryItemSchema),
  /** Ids of existing memories the new evidence contradicts. */
  contradicted: z.array(z.string()).default([]),
});
export type LearnResponse = z.infer<typeof LearnResponseSchema>;
