/**
 * Data the default handlers answer with, and builders tests use to vary it. Everything here
 * satisfies the shared schemas.
 */

import { HttpResponse } from 'msw/http';
import type {
  ActivityCheck,
  ChatStreamEvent,
  LegsRequest,
  PlanStreamEvent,
  PublicConfig,
  VerifyResponse,
} from '../../../shared/api.ts';
import { PublicConfigSchema } from '../../../shared/api.ts';
import { addDays } from '../../../shared/engine/time.ts';
import type {
  Activity,
  DailyWeather,
  Itinerary,
  PlaceDetails,
  PlaceSummary,
  TransportOption,
} from '../../../shared/schemas.ts';
import { ItinerarySchema } from '../../../shared/schemas.ts';

export const START_DATE = '2026-05-04';

type ActivitySeed = Partial<Activity> & Pick<Activity, 'id' | 'time' | 'title' | 'type'>;

export function sampleActivity(seed: ActivitySeed): Activity {
  return {
    description: `${seed.title}, a sample stop.`,
    location: `${seed.title}, Florence`,
    durationMinutes: 60,
    estimatedCost: 10,
    isLocked: false,
    feedback: 'neutral',
    ...seed,
  };
}

/**
 * Two days in Florence with located stops (ids `duomo`, `lunch`, `uffizi` on day 1; `boboli`,
 * `gelato` on day 2), no travel legs, not yet verified.
 */
export function sampleItinerary(overrides: Partial<Itinerary> = {}): Itinerary {
  const stop = (seed: ActivitySeed, lat: number, lng: number) =>
    sampleActivity({ coordinates: { lat, lng }, ...seed });
  return ItinerarySchema.parse({
    id: 'trip-florence',
    destination: 'Florence',
    title: 'Two days in Florence',
    currency: 'EUR',
    totalBudget: 400,
    travelers: 2,
    startDate: START_DATE,
    timeZone: 'Europe/Rome',
    countryCode: 'IT',
    center: { lat: 43.7696, lng: 11.2558 },
    logistics: {
      arrival: { type: 'train', location: 'Firenze SMN', time: '08:00' },
      departure: { type: 'train', location: 'Firenze SMN', time: '18:00' },
      accommodation: { name: 'Hotel Arno', address: 'Lungarno 1' },
    },
    days: [
      {
        date: START_DATE,
        dayNumber: 1,
        title: 'Old town',
        activities: [
          stop({ id: 'duomo', time: '09:00', title: 'Duomo', type: 'culture' }, 43.7731, 11.256),
          stop({ id: 'lunch', time: '12:30', title: 'Trattoria Mario', type: 'food' }, 43.7762, 11.2547),
          stop({ id: 'uffizi', time: '14:30', title: 'Uffizi', type: 'culture' }, 43.7678, 11.2553),
        ],
      },
      {
        date: addDays(START_DATE, 1),
        dayNumber: 2,
        title: 'Oltrarno',
        activities: [
          stop({ id: 'boboli', time: '10:00', title: 'Boboli Gardens', type: 'nature' }, 43.7625, 11.2486),
          stop({ id: 'gelato', time: '13:00', title: 'Gelateria', type: 'food' }, 43.7672, 11.2501),
        ],
      },
    ],
    ...overrides,
  });
}

/* Configuration ------------------------------------------------------ */

export type ConfigVariant = 'demo' | 'openData' | 'googleStrict' | 'googleGlobal';

const features = (on: Partial<PublicConfig['features']> = {}): PublicConfig['features'] => ({
  llm: false,
  googlePlaces: false,
  googleRoutes: false,
  googleWeather: false,
  googleMapsJs: false,
  supabase: false,
  webSearch: false,
  events: false,
  authRequired: false,
  ...on,
});

const tiles = { url: 'https://tiles.example/{z}/{x}/{y}.png', attribution: '© OpenStreetMap contributors' };

const google: Omit<PublicConfig, 'googleMaps' | 'placeDetailsUi'> = {
  mode: 'live',
  version: 'test',
  features: features({
    llm: true,
    googlePlaces: true,
    googleRoutes: true,
    googleWeather: true,
    googleMapsJs: true,
    supabase: true,
    webSearch: true,
    events: true,
  }),
  supabase: { url: 'https://project.example', anonKey: 'anon-key' },
  tiles,
  providers: { places: 'google', autocomplete: 'google', routing: 'google', weather: 'google' },
};

const VARIANTS: Record<ConfigVariant, PublicConfig> = {
  demo: {
    mode: 'mock',
    version: 'test',
    features: features(),
    placeDetailsUi: 'api',
    tiles,
    providers: { places: 'mock', autocomplete: 'mock', routing: 'mock', weather: 'mock' },
  },
  openData: {
    mode: 'live',
    version: 'test',
    features: features({ llm: true }),
    placeDetailsUi: 'api',
    tiles,
    providers: { places: 'osm', autocomplete: 'osm', routing: 'osrm', weather: 'open-meteo' },
  },
  /** EEA billing: place details must be rendered by Google's Places UI Kit. */
  googleStrict: {
    ...google,
    placeDetailsUi: 'google_ui_kit',
    googleMaps: { browserKey: 'browser-key', mapId: 'map-id', eea: true },
  },
  googleGlobal: {
    ...google,
    placeDetailsUi: 'api',
    googleMaps: { browserKey: 'browser-key', mapId: 'map-id', eea: false },
  },
};

export function publicConfig(
  variant: ConfigVariant = 'openData',
  overrides: Partial<PublicConfig> = {},
): PublicConfig {
  return PublicConfigSchema.parse({ ...VARIANTS[variant], ...overrides });
}

/* Places, routes, weather -------------------------------------------- */

export function placeSummary(overrides: Partial<PlaceSummary> = {}): PlaceSummary {
  return {
    provider: 'osm',
    id: 'osm:node/1',
    name: 'Mercato Centrale',
    address: 'Piazza del Mercato Centrale',
    location: { lat: 43.7765, lng: 11.2531 },
    primaryTypeLabel: 'Market',
    ...overrides,
  };
}

export function placeDetails(overrides: Partial<PlaceDetails> = {}): PlaceDetails {
  return { ...placeSummary(), websiteUri: 'https://example.com', attributions: [], ...overrides };
}

export function transportOptions(): TransportOption[] {
  return [
    { id: 'walk', mode: 'walk', label: 'Walk', durationMinutes: 12, cost: 0, source: 'osrm' },
    { id: 'transit', mode: 'transit', label: 'Bus', durationMinutes: 9, cost: 3, source: 'osrm' },
    { id: 'drive', mode: 'drive', label: 'Taxi', durationMinutes: 6, cost: 11, source: 'osrm' },
  ];
}

/** Answers every requested journey, keeping the requested ids. */
export function legsResponse(request: Pick<LegsRequest, 'legs'>) {
  return {
    legs: request.legs.map((leg) => ({ id: leg.id, options: transportOptions() })),
    provider: 'osrm',
    attribution: 'Routes © OpenStreetMap contributors',
  };
}

/** Every stop verified, no warnings. */
export function verifyResponse(
  itinerary: Itinerary,
  check: (activity: Activity) => Partial<ActivityCheck> = () => ({}),
): VerifyResponse {
  return {
    checks: itinerary.days.flatMap((day) =>
      day.activities.map((activity) => ({
        activityId: activity.id,
        verification: 'verified' as const,
        warnings: [],
        ...check(activity),
      })),
    ),
    tripWarnings: [],
    checkedAt: '2026-05-01T10:00:00.000Z',
    // every stop was looked up, so the stored place data may be dated
    verifiedAt: '2026-05-01T10:00:00.000Z',
    provider: 'osm',
  };
}

export function weatherDays(start: string, end: string): DailyWeather[] {
  const days: DailyWeather[] = [];
  for (let date = start; date <= end && days.length < 16; date = addDays(date, 1)) {
    days.push({ date, kind: 'forecast', condition: 'clear', tempMaxC: 22, tempMinC: 12 });
  }
  return days;
}

/* Streams ------------------------------------------------------------ */

export function planStream(
  itinerary: Itinerary = sampleItinerary(),
  extra: Partial<Extract<PlanStreamEvent, { type: 'result' }>> = {},
): PlanStreamEvent[] {
  return [
    { type: 'stage', stage: 'research', status: 'start', message: 'Researching Florence' },
    { type: 'stage', stage: 'research', status: 'done' },
    { type: 'stage', stage: 'draft', status: 'start' },
    { type: 'progress', message: 'Drafting two days' },
    {
      type: 'outline',
      title: itinerary.title,
      days: itinerary.days.map((d) => ({
        dayNumber: d.dayNumber,
        date: d.date,
        ...(d.title ? { title: d.title } : {}),
      })),
    },
    { type: 'stage', stage: 'draft', status: 'done' },
    { type: 'result', itinerary, ...extra },
  ];
}

export function chatStream(): ChatStreamEvent[] {
  return [
    { type: 'tool', id: 't1', name: 'search_places', status: 'start', label: 'Searching places' },
    { type: 'tool', id: 't1', name: 'search_places', status: 'done', label: 'Searching places' },
    { type: 'text', delta: 'Here is a gelato stop ' },
    { type: 'text', delta: 'for the afternoon ☕.' },
    { type: 'places', places: [placeSummary()] },
    {
      type: 'proposal',
      change: {
        id: 'change-1',
        summary: 'Add a gelato stop on day 1',
        ops: [
          {
            op: 'add_activity',
            dayNumber: 1,
            activity: { title: 'Gelato', type: 'food', time: '17:00', durationMinutes: 30 },
          },
        ],
      },
    },
    { type: 'suggestions', prompts: ['Something for the evening?'] },
    { type: 'done' },
  ];
}

export interface SseOptions {
  /** Split the body into chunks of this many bytes (events and characters get cut apart). */
  chunkSize?: number;
  /** Send a comment line before every event. */
  heartbeat?: boolean;
  /** Leave the stream open after the last event. */
  keepOpen?: boolean;
}

/** The wire form of events. Strings are sent as they are, for malformed input. */
export function sseBody(events: ReadonlyArray<object | string>, heartbeat = false): string {
  return events
    .map((event) => {
      const frame = typeof event === 'string' ? event : `data: ${JSON.stringify(event)}\n\n`;
      return heartbeat ? `: ping\n\n${frame}` : frame;
    })
    .join('');
}

const eventStream = (stream: ReadableStream<Uint8Array>) =>
  // Chunked, as a real server sends it. Without framing, Node's fetch trips an assertion when a
  // test aborts a stream that is still open.
  new HttpResponse(stream, {
    headers: { 'content-type': 'text/event-stream', 'transfer-encoding': 'chunked' },
  });

export function sseResponse(events: ReadonlyArray<object | string>, options: SseOptions = {}) {
  const bytes = new TextEncoder().encode(sseBody(events, options.heartbeat));
  const size = options.chunkSize ?? bytes.length;
  return eventStream(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size));
        if (!options.keepOpen) controller.close();
      },
    }),
  );
}

/**
 * A stream the test drives by hand, for looking at the state in between events:
 * `server.use(http.post(url(path), () => stream.response()))`, then `stream.send(...)`.
 */
export function controlledStream() {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let requested = false;
  return {
    response: () => {
      requested = true;
      return eventStream(
        new ReadableStream<Uint8Array>({
          start(c) {
            controller = c;
          },
        }),
      );
    },
    /** True once the request has arrived. */
    requested: () => requested,
    send: (...events: ReadonlyArray<object>) =>
      controller?.enqueue(new TextEncoder().encode(sseBody(events))),
    end: () => controller?.close(),
  };
}
