/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Cicerone domain model (schema version 2).
 *
 * Single source of truth for the data that flows between the browser, the server
 * and storage. Every type is inferred from a zod schema so the same definition
 * validates API payloads, LLM output and persisted trips.
 *
 * Conventions
 * - Dates are calendar dates `YYYY-MM-DD` in the destination's local calendar.
 * - Times are `HH:MM` (24h) local to the destination. Never parse them with `new Date()`.
 * - Money amounts are plain numbers in `Itinerary.currency` (ISO 4217) and cover the whole party
 *   unless a field name says `perPerson`.
 * - Fields marked "legacy" only exist so trips saved by v1 keep loading; new code must not write them.
 */

import { z } from 'zod';

/**
 * Raise it when trips hold something that must not get lost: tabs and devices still running an older
 * build then leave such trips alone, whereas a new optional field is dropped when they edit the trip.
 */
export const SCHEMA_VERSION = 2 as const;

/* ------------------------------------------------------------------ */
/* Primitives                                                          */
/* ------------------------------------------------------------------ */

export const LatLngSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
export type LatLng = z.infer<typeof LatLngSchema>;

/** `HH:MM`, 24h clock. */
export const TimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:MM');
/** `YYYY-MM-DD` calendar date. */
export const DateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');

export const SourceRefSchema = z.object({
  title: z.string(),
  url: z.string(),
  domain: z.string().optional(),
  kind: z.enum(['web', 'maps', 'wikipedia', 'official', 'social']).optional(),
});
export type SourceRef = z.infer<typeof SourceRefSchema>;

/* ------------------------------------------------------------------ */
/* Places                                                              */
/* ------------------------------------------------------------------ */

export const PlaceProviderIdSchema = z.enum(['google', 'osm', 'wikipedia', 'mock']);
export type PlaceProviderId = z.infer<typeof PlaceProviderIdSchema>;

/**
 * Durable pointer to a real-world place. This is what gets persisted on an activity.
 * Volatile details (rating, opening hours, photos) are hydrated at view time from
 * `/api/places/details` and must not be stored long term.
 */
export const PlaceRefSchema = z.object({
  provider: PlaceProviderIdSchema,
  /** Provider-scoped id: a Google place id (`ChIJ...`), or `osm:<type>/<id>`, `wiki:<lang>:<title>`. */
  id: z.string().min(1),
  name: z.string().optional(),
  address: z.string().optional(),
});
export type PlaceRef = z.infer<typeof PlaceRefSchema>;

export const PlacePhotoSchema = z.object({
  /** URL the browser can load directly (for Google photos this is our `/api/places/photo` proxy). */
  url: z.string(),
  widthPx: z.number().optional(),
  heightPx: z.number().optional(),
  attributions: z.array(z.object({ name: z.string(), url: z.string().optional() })).optional(),
  source: z.enum(['google', 'wikimedia', 'other']).optional(),
});
export type PlacePhoto = z.infer<typeof PlacePhotoSchema>;

const HoursPointSchema = z.object({
  /** 0 = Sunday ... 6 = Saturday (Google Places convention). */
  day: z.number().int().min(0).max(6),
  hour: z.number().int().min(0).max(23),
  minute: z.number().int().min(0).max(59),
});

export const OpeningHoursSchema = z.object({
  /** A period without `close` that opens Sunday 00:00 means "always open". */
  periods: z.array(z.object({ open: HoursPointSchema, close: HoursPointSchema.optional() })),
  weekdayDescriptions: z.array(z.string()).optional(),
});
export type OpeningHours = z.infer<typeof OpeningHoursSchema>;

export const PlaceSummarySchema = z.object({
  provider: PlaceProviderIdSchema,
  id: z.string().min(1),
  name: z.string(),
  address: z.string().optional(),
  location: LatLngSchema.optional(),
  /** Provider type tags, e.g. Google `restaurant`, `museum`, or OSM `tourism=museum`. */
  types: z.array(z.string()).optional(),
  primaryType: z.string().optional(),
  /** Human readable category, e.g. "Art museum". */
  primaryTypeLabel: z.string().optional(),
  rating: z.number().min(0).max(5).optional(),
  userRatingCount: z.number().int().nonnegative().optional(),
  /** 0 = free ... 4 = very expensive. */
  priceLevel: z.number().int().min(0).max(4).optional(),
  photo: PlacePhotoSchema.optional(),
  googleMapsUri: z.string().optional(),
  openNow: z.boolean().optional(),
  businessStatus: z.enum(['operational', 'closed_temporarily', 'closed_permanently']).optional(),
  /** One-line description (editorial or Wikipedia extract). */
  blurb: z.string().optional(),
  /** Attribution strings that must be shown next to this content (e.g. "Powered by Google"). */
  attributions: z.array(z.string()).optional(),
});
export type PlaceSummary = z.infer<typeof PlaceSummarySchema>;

export const PlaceDetailsSchema = PlaceSummarySchema.extend({
  websiteUri: z.string().optional(),
  phone: z.string().optional(),
  openingHours: OpeningHoursSchema.optional(),
  /** IANA time zone id of the place when known. */
  timeZone: z.string().optional(),
  utcOffsetMinutes: z.number().optional(),
  editorialSummary: z.string().optional(),
  /** AI/provider generated digest of reviews, when the provider offers one. */
  reviewSummary: z.string().optional(),
  /** Where the reader reports a problem with `reviewSummary`; show it next to the text. */
  reviewSummaryFlagUri: z.string().optional(),
  photos: z.array(PlacePhotoSchema).optional(),
  accessibility: z
    .object({
      wheelchairAccessibleEntrance: z.boolean().optional(),
      wheelchairAccessibleParking: z.boolean().optional(),
      wheelchairAccessibleRestroom: z.boolean().optional(),
      wheelchairAccessibleSeating: z.boolean().optional(),
    })
    .optional(),
  /** Boolean attributes such as servesVegetarianFood, goodForChildren, reservable, outdoorSeating. */
  attributes: z.record(z.string(), z.boolean()).optional(),
  wikipediaUrl: z.string().optional(),
});
export type PlaceDetails = z.infer<typeof PlaceDetailsSchema>;

/* ------------------------------------------------------------------ */
/* Transport between activities                                        */
/* ------------------------------------------------------------------ */

/** Modes a routing provider can compute. */
export const TravelModeSchema = z.enum(['walk', 'transit', 'drive', 'bicycle']);
export type TravelMode = z.infer<typeof TravelModeSchema>;

export const TransportOptionSchema = z.object({
  /** Stable within a leg, e.g. `walk`, `transit`, `drive`, `taxi`. */
  id: z.string().min(1),
  mode: z.enum(['walk', 'transit', 'drive', 'bicycle', 'taxi', 'other']),
  /** Short label for the UI: "Walk", "Metro A", "Taxi". */
  label: z.string(),
  durationMinutes: z.number().nonnegative(),
  distanceMeters: z.number().nonnegative().optional(),
  /** Estimated cost for the whole party in the itinerary currency. 0 = free. */
  cost: z.number().nonnegative().optional(),
  /** e.g. "Metro A · 4 stops · 1 change". */
  summary: z.string().optional(),
  /** Encoded polyline, precision 5 (Google format). */
  polyline: z.string().optional(),
  /** Where the numbers come from. `estimate` and `llm` must be presented as approximate. */
  source: z.enum(['google', 'osrm', 'valhalla', 'estimate', 'llm', 'mock']),
});
export type TransportOption = z.infer<typeof TransportOptionSchema>;

/** How to get from an activity to the next one in the same day. */
export const TravelLegSchema = z.object({
  options: z.array(TransportOptionSchema),
  selectedOptionId: z.string().optional(),
  /**
   * The mode the traveler picked for this leg. It is their own choice, so it is kept when the
   * options themselves may not be stored, and restored when the options are fetched again.
   */
  preferredMode: TransportOptionSchema.shape.mode.optional(),
  /** ISO timestamp of when the options were computed. */
  computedAt: z.string().optional(),
});
export type TravelLeg = z.infer<typeof TravelLegSchema>;

/* ------------------------------------------------------------------ */
/* Activities and days                                                 */
/* ------------------------------------------------------------------ */

export const ActivityTypeSchema = z.enum([
  'food',
  'culture',
  'nature',
  'transport',
  'leisure',
  'logistics',
  'blocked',
  'custom',
  'shopping',
  'nightlife',
]);
export type ActivityType = z.infer<typeof ActivityTypeSchema>;

export const PriceDetailSchema = z.object({
  category: z.enum(['free', 'paid', 'partial_free']),
  amount: z.number().nonnegative().optional(),
  perPerson: z.number().nonnegative().optional(),
  currency: z.string().optional(),
  bookingLink: z.string().optional(),
  /** e.g. "Free on first Sundays", "Students 50% off". */
  description: z.string().optional(),
});
export type PriceDetail = z.infer<typeof PriceDetailSchema>;

export const ActivityWarningCodeSchema = z.enum([
  'closed',
  'hours_unknown',
  'tight_connection',
  'overlap',
  'outside_day_window',
  'unverified_place',
  'far_from_previous',
  'over_budget',
  'weather',
  'booking_recommended',
  'locked_conflict',
]);
export type ActivityWarningCode = z.infer<typeof ActivityWarningCodeSchema>;

export const ActivityWarningSchema = z.object({
  code: ActivityWarningCodeSchema,
  message: z.string(),
  severity: z.enum(['info', 'warn', 'error']),
});
export type ActivityWarning = z.infer<typeof ActivityWarningSchema>;

export const ActivityLinkSchema = z.object({
  kind: z.enum(['official', 'tickets', 'reservation', 'maps', 'directions', 'info']),
  label: z.string(),
  url: z.string(),
});
export type ActivityLink = z.infer<typeof ActivityLinkSchema>;

export const FeedbackSchema = z.enum(['neutral', 'like', 'dislike']);
export type Feedback = z.infer<typeof FeedbackSchema>;

export const ActivitySchema = z.object({
  id: z.string().min(1),
  /** Local start time. */
  time: TimeSchema,
  /** The traveler asked for this hour: other edits may push the stop later, but never pull it earlier. */
  timeChosen: z.boolean().optional(),
  title: z.string(),
  description: z.string().default(''),
  /** Human readable address or area. */
  location: z.string().default(''),
  type: ActivityTypeSchema,
  durationMinutes: z.number().int().nonnegative(),
  /** Whole party, itinerary currency. */
  estimatedCost: z.number().nonnegative().default(0),
  priceDetail: PriceDetailSchema.optional(),
  /** What the traveler actually paid (budget tracking). */
  actualCost: z.number().nonnegative().optional(),
  /** Locked = time and place are fixed; planners and optimizers must not move it. */
  isLocked: z.boolean().default(false),
  /** Mandatory = must stay in the trip, but may be rescheduled. */
  isMandatory: z.boolean().optional(),
  feedback: FeedbackSchema.default('neutral'),
  coordinates: LatLngSchema.optional(),
  /** Verified place this activity happens at. */
  place: PlaceRefSchema.optional(),
  /** `verified` = matched to a real place by a places provider. */
  verification: z.enum(['verified', 'unverified', 'ambiguous']).optional(),
  /** Travel from this activity to the next one of the day. Absent on the last activity. */
  leg: TravelLegSchema.optional(),
  userNotes: z.string().optional(),
  googleMapsUrl: z.string().optional(),
  imageUrl: z.string().optional(),
  /** Free-form descriptors used for personalization, e.g. `street-food`, `viewpoint`, `kid-friendly`. */
  tags: z.array(z.string()).optional(),
  /** Why this was picked for this traveler ("Because you love contemporary art"). */
  why: z.string().optional(),
  /** Short practical tips ("Book the 9:00 slot to skip the line"). */
  tips: z.array(z.string()).optional(),
  bookingRequired: z.boolean().optional(),
  links: z.array(ActivityLinkSchema).optional(),
  warnings: z.array(ActivityWarningSchema).optional(),
  sources: z.array(SourceRefSchema).optional(),
  /** legacy v1: "Walk: 15m (Free) | Metro: 10m ($2)". Migrated into `leg`. */
  transportToNext: z.string().optional(),
  /** legacy v1: the selected raw option string. Migrated into `leg.selectedOptionId`. */
  selectedTransport: z.string().optional(),
});
export type Activity = z.infer<typeof ActivitySchema>;

export const DayPlanSchema = z.object({
  date: DateSchema,
  dayNumber: z.number().int().min(1),
  /** Theme of the day, e.g. "Trastevere and the Vatican". */
  title: z.string().optional(),
  summary: z.string().optional(),
  /** Base city for multi-city trips. */
  city: z.string().optional(),
  activities: z.array(ActivitySchema),
});
export type DayPlan = z.infer<typeof DayPlanSchema>;

/* ------------------------------------------------------------------ */
/* Logistics                                                           */
/* ------------------------------------------------------------------ */

export const TransferTypeSchema = z.enum(['flight', 'train', 'car', 'bus']);
export type TransferType = z.infer<typeof TransferTypeSchema>;

const TransferSchema = z.object({
  type: TransferTypeSchema,
  /** Airport / station code or city. */
  location: z.string().default(''),
  time: z.string().default(''),
  address: z.string().optional(),
  /** Flight or train number, booking reference. */
  reference: z.string().optional(),
  coordinates: LatLngSchema.optional(),
});

export const TripLogisticsSchema = z.object({
  arrival: TransferSchema,
  departure: TransferSchema,
  accommodation: z.object({
    name: z.string().default(''),
    address: z.string().default(''),
    coordinates: LatLngSchema.optional(),
    place: PlaceRefSchema.optional(),
  }),
});
export type TripLogistics = z.infer<typeof TripLogisticsSchema>;

/* ------------------------------------------------------------------ */
/* Personalization (planning-relevant preferences)                     */
/* ------------------------------------------------------------------ */

export const PaceSchema = z.enum(['relaxed', 'balanced', 'packed']);
export type Pace = z.infer<typeof PaceSchema>;

export const BudgetStyleSchema = z.enum(['budget', 'mid', 'premium', 'luxury']);
export type BudgetStyle = z.infer<typeof BudgetStyleSchema>;

export const MobilitySchema = z.enum(['none', 'limited_walking', 'wheelchair', 'stroller']);
export type Mobility = z.infer<typeof MobilitySchema>;

export const CompanionsSchema = z.enum(['solo', 'couple', 'family', 'friends', 'group']);
export type Companions = z.infer<typeof CompanionsSchema>;

/**
 * Preferences that shape planning. Used both as the durable part of a traveler profile
 * and as a per-trip snapshot/override on `Itinerary.preferences`.
 */
export const TravelPreferencesSchema = z.object({
  pace: PaceSchema.optional(),
  budgetStyle: BudgetStyleSchema.optional(),
  /** e.g. `vegetarian`, `vegan`, `halal`, `kosher`, `gluten_free`, `lactose_free`, `pescatarian`, `nut_allergy`. */
  dietary: z.array(z.string()).optional(),
  mobility: MobilitySchema.optional(),
  /** Longest walk the traveler accepts between two stops. */
  maxWalkMinutes: z.number().int().positive().optional(),
  /** Ordered by preference. */
  transportModes: z.array(TravelModeSchema).optional(),
  dayStart: TimeSchema.optional(),
  dayEnd: TimeSchema.optional(),
  companions: CompanionsSchema.optional(),
  kidsAges: z.array(z.number().int().min(0).max(17)).optional(),
  /** Things to steer away from: `crowds`, `tourist_traps`, `long_queues`, `early_mornings`... or free text. */
  avoid: z.array(z.string()).optional(),
  /** Things to lean into: `street_food`, `rooftop_bars`, `live_music`... or free text. */
  loves: z.array(z.string()).optional(),
  /** BCP 47 language tag for generated content, e.g. `en`, `it`. */
  language: z.string().optional(),
  /** Anything else, in the traveler's own words. */
  notes: z.string().max(2000).optional(),
});
export type TravelPreferences = z.infer<typeof TravelPreferencesSchema>;

/* ------------------------------------------------------------------ */
/* Wishlist / imports                                                  */
/* ------------------------------------------------------------------ */

export const ExtractedPlaceSchema = z.object({
  name: z.string(),
  /** What the source says about it / why it is worth visiting. */
  note: z.string().optional(),
  category: ActivityTypeSchema.optional(),
  city: z.string().optional(),
  /** Present when a places provider matched it. */
  place: PlaceSummarySchema.optional(),
  /**
   * Where the source itself pins the place (a map file or a maps link), when no provider matched it.
   * Lets an unmatched pin still appear on the map and join the plan with coordinates.
   */
  location: LatLngSchema.optional(),
  /**
   * Which part of the world an unmatched place is in, when its source says no more (most maps links).
   * Good for searching around there, too vague for a pin.
   */
  around: LatLngSchema.optional(),
});
export type ExtractedPlace = z.infer<typeof ExtractedPlaceSchema>;

export const WishlistItemSchema = z.object({
  id: z.string().min(1),
  /** The URL or text the user pasted. For images: the file name. */
  content: z.string(),
  type: z.enum(['url', 'text', 'image']),
  analysis: z
    .object({
      possibleName: z.string(),
      summary: z.string(),
      tags: z.array(z.string()).default([]),
    })
    .optional(),
  /** Every place found in the source (a blog post or video usually mentions several). */
  places: z.array(ExtractedPlaceSchema).optional(),
  /** Metadata of the scraped page / post. */
  source: z
    .object({
      title: z.string().optional(),
      siteName: z.string().optional(),
      author: z.string().optional(),
      thumbnailUrl: z.string().optional(),
      url: z.string().optional(),
    })
    .optional(),
  addedToPlan: z.boolean().optional(),
  createdAt: z.string().optional(),
});
export type WishlistItem = z.infer<typeof WishlistItemSchema>;

/* ------------------------------------------------------------------ */
/* Itinerary                                                           */
/* ------------------------------------------------------------------ */

export const ItinerarySchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION).default(SCHEMA_VERSION),
  id: z.string().min(1),
  destination: z.string(),
  title: z.string().default(''),
  /** 1-3 sentence overview of the trip. */
  summary: z.string().optional(),
  /** On-trip budget (activities, food, local transport) for the whole party. */
  totalBudget: z.number().nonnegative().default(0),
  /** ISO 4217 code, e.g. `EUR`. Legacy trips may hold a symbol such as `$`. */
  currency: z.string().default('USD'),
  days: z.array(DayPlanSchema),
  logistics: TripLogisticsSchema,
  wishlist: z.array(WishlistItemSchema).default([]),
  startDate: DateSchema.optional(),
  durationDays: z.number().int().positive().optional(),
  travelers: z.number().int().positive().optional(),
  interests: z.array(z.string()).optional(),
  /** Snapshot of the preferences this plan was generated with; editable per trip. */
  preferences: TravelPreferencesSchema.optional(),
  /** Free-form brief the traveler gave ("honeymoon, we love long dinners"). */
  notes: z.string().optional(),
  center: LatLngSchema.optional(),
  /** ISO 3166-1 alpha-2. */
  countryCode: z.string().length(2).optional(),
  /** IANA time zone of the destination. */
  timeZone: z.string().optional(),
  coverImageUrl: z.string().optional(),
  /** Web sources the plan relied on (events, closures, seasonal info). */
  sources: z.array(SourceRefSchema).optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  /** ISO timestamp of the last successful `/api/trips/verify` run (places, hours, feasibility). */
  verifiedAt: z.string().optional(),
  generatedBy: z
    .object({
      model: z.string().optional(),
      pipeline: z.string().optional(),
      mode: z.enum(['live', 'mock']).optional(),
    })
    .optional(),
});
export type Itinerary = z.infer<typeof ItinerarySchema>;

/* ------------------------------------------------------------------ */
/* Trip input (what the planner form produces)                         */
/* ------------------------------------------------------------------ */

export const MAX_TRIP_DAYS = 30;

export const TripInputSchema = z.object({
  /** Free text; may name several cities ("Rome, Florence and Venice"). */
  destination: z.string().min(1).max(200),
  /** Present when the destination was picked from autocomplete. */
  destinationPlace: z
    .object({
      placeId: z.string().optional(),
      name: z.string(),
      location: LatLngSchema.optional(),
      countryCode: z.string().optional(),
    })
    .optional(),
  startDate: DateSchema,
  durationDays: z.number().int().min(1).max(MAX_TRIP_DAYS),
  /** On-trip budget for the whole party. Omit to let the planner propose one. */
  budgetAmount: z.number().nonnegative().optional(),
  /** ISO 4217 code for `budgetAmount`. */
  currency: z.string().optional(),
  travelers: z.number().int().min(1).max(50),
  interests: z.array(z.string()).max(30),
  /** Free text list of must-see places. */
  mustVisit: z.string().max(2000).optional(),
  logistics: TripLogisticsSchema,
  preferences: TravelPreferencesSchema.optional(),
  /** Free-form brief ("anniversary trip, slow mornings"). */
  notes: z.string().max(2000).optional(),
  /** Imported inspirations the planner should try to include. */
  wishlist: z.array(WishlistItemSchema).max(50).optional(),
  /** legacy v1 free-text budget such as "$3000". Parsed when `budgetAmount` is absent. */
  budget: z.string().optional(),
});
export type TripInput = z.infer<typeof TripInputSchema>;

/* ------------------------------------------------------------------ */
/* Chat                                                                */
/* ------------------------------------------------------------------ */

export const ChatRoleSchema = z.enum(['user', 'model']);

export const ChatMessageSchema = z.object({
  id: z.string().optional(),
  role: ChatRoleSchema,
  text: z.string(),
  isSystem: z.boolean().optional(),
  createdAt: z.string().optional(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

/* ------------------------------------------------------------------ */
/* Weather                                                             */
/* ------------------------------------------------------------------ */

export const WeatherConditionSchema = z.enum([
  'clear',
  'partly_cloudy',
  'cloudy',
  'fog',
  'drizzle',
  'rain',
  'heavy_rain',
  'snow',
  'thunderstorm',
  'windy',
  'unknown',
]);
export type WeatherCondition = z.infer<typeof WeatherConditionSchema>;

export const HourlyWeatherSchema = z.object({
  /** Local hour `HH:00`. */
  time: TimeSchema,
  condition: WeatherConditionSchema,
  tempC: z.number(),
  precipProbability: z.number().min(0).max(100).optional(),
});
export type HourlyWeather = z.infer<typeof HourlyWeatherSchema>;

export const DailyWeatherSchema = z.object({
  date: DateSchema,
  /** `forecast` = real forecast; `climate` = typical conditions from past years (far-future dates). */
  kind: z.enum(['forecast', 'climate', 'observed']),
  condition: WeatherConditionSchema,
  tempMaxC: z.number(),
  tempMinC: z.number(),
  precipProbability: z.number().min(0).max(100).optional(),
  precipMm: z.number().nonnegative().optional(),
  windKph: z.number().nonnegative().optional(),
  uvIndex: z.number().nonnegative().optional(),
  /** Local `HH:MM`. */
  sunrise: TimeSchema.optional(),
  sunset: TimeSchema.optional(),
  summary: z.string().optional(),
  hourly: z.array(HourlyWeatherSchema).optional(),
});
export type DailyWeather = z.infer<typeof DailyWeatherSchema>;

/* ------------------------------------------------------------------ */
/* Destination intelligence                                            */
/* ------------------------------------------------------------------ */

export const TripEventSchema = z.object({
  name: z.string(),
  date: DateSchema.optional(),
  endDate: DateSchema.optional(),
  venue: z.string().optional(),
  description: z.string().optional(),
  url: z.string().optional(),
  category: z.string().optional(),
});
export type TripEvent = z.infer<typeof TripEventSchema>;

export const DestinationBriefSchema = z.object({
  destination: z.string(),
  summary: z.string(),
  countryCode: z.string().optional(),
  countryName: z.string().optional(),
  currency: z
    .object({
      code: z.string(),
      name: z.string().optional(),
      symbol: z.string().optional(),
      /** 1 unit of `homeCurrency` = `rate` units of `code`. */
      rate: z.number().positive().optional(),
      homeCurrency: z.string().optional(),
      rateDate: z.string().optional(),
    })
    .optional(),
  languages: z.array(z.string()).optional(),
  timeZone: z.string().optional(),
  plugTypes: z.array(z.string()).optional(),
  /** Mains voltage, e.g. "230 V". */
  voltage: z.string().optional(),
  drivingSide: z.enum(['left', 'right']).optional(),
  emergencyNumber: z.string().optional(),
  /** What changes at the border, when the destination covers more countries ("London and Paris"). */
  otherCountries: z
    .array(
      z.object({
        countryCode: z.string(),
        countryName: z.string(),
        currency: z.object({ code: z.string(), name: z.string().optional() }).optional(),
        plugTypes: z.array(z.string()).optional(),
        drivingSide: z.enum(['left', 'right']).optional(),
        emergencyNumber: z.string().optional(),
      }),
    )
    .optional(),
  tipping: z.string().optional(),
  transportTips: z.array(z.string()).optional(),
  safetyTips: z.array(z.string()).optional(),
  etiquette: z.array(z.string()).optional(),
  phrases: z
    .array(z.object({ phrase: z.string(), translation: z.string(), pronunciation: z.string().optional() }))
    .optional(),
  /** BCP 47 tag of the language the phrases are in: not always the first one of the country. */
  phrasesLanguage: z.string().optional(),
  /** Public holidays that fall inside the trip dates: empty when there are none, absent when unknown. */
  holidays: z
    .array(z.object({ date: DateSchema, name: z.string(), localName: z.string().optional() }))
    .optional(),
  /** What is on during the trip: empty when nothing was found, absent when nobody could look. */
  events: z.array(TripEventSchema).optional(),
  packing: z.array(z.string()).optional(),
  bestAreas: z.array(z.object({ name: z.string(), why: z.string() })).optional(),
  /** Entry / visa note. Always informational; the UI must show a "check official sources" disclaimer. */
  entryNote: z.string().optional(),
  sources: z.array(SourceRefSchema).default([]),
  generatedAt: z.string().optional(),
});
export type DestinationBrief = z.infer<typeof DestinationBriefSchema>;

export const DestinationIdeaSchema = z.object({
  destination: z.string(),
  country: z.string().optional(),
  tagline: z.string(),
  why: z.string(),
  bestFor: z.array(z.string()).default([]),
  estimatedDailyBudget: z.number().nonnegative().optional(),
  currency: z.string().optional(),
  weatherNote: z.string().optional(),
  imageUrl: z.string().optional(),
  location: LatLngSchema.optional(),
});
export type DestinationIdea = z.infer<typeof DestinationIdeaSchema>;
