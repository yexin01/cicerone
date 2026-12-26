/** Builds `AppDeps` once from the environment. The selection rules live in each family's `index.ts`. */
import type { PublicConfig } from '../shared/api.ts';
import { isGoogleMode, isSupabaseConfigured } from './env.ts';
import { createMemoryCache } from './lib/cache.ts';
import { buildUserAgent, createHttp } from './lib/http.ts';
import { createLogger } from './lib/logger.ts';
import type { ProviderContext } from './providers/context.ts';
import { createEventsProvider } from './providers/events/index.ts';
import { createFactsProvider } from './providers/facts/index.ts';
import { createGeocodingProvider } from './providers/geocoding/index.ts';
import { createKnowledgeProvider } from './providers/knowledge/index.ts';
import { createLlmProvider } from './providers/llm/index.ts';
import { createPlacesProvider } from './providers/places/index.ts';
import { createRoutingProvider } from './providers/routing/index.ts';
import { createSearchProvider } from './providers/search/index.ts';
import { createWeatherProvider } from './providers/weather/index.ts';
import { createWebFetcher } from './providers/web/index.ts';
import type { AppDeps, Env } from './types.ts';

const OSM_TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION = '© OpenStreetMap contributors';

export function buildDeps(env: Env, overrides: Partial<AppDeps> = {}): AppDeps {
  const config = overrides.env ?? env;
  const now = overrides.now ?? (() => new Date());
  const logger = overrides.logger ?? createLogger({ level: config.nodeEnv === 'test' ? 'silent' : 'info' });
  const cache = overrides.cache ?? createMemoryCache();
  const http = createHttp({ userAgent: buildUserAgent(config), logger });
  const ctx: ProviderContext = { env: config, cache, logger, http, now };

  for (const problem of config.problems) logger.warn(problem);
  const { googleMapsServerKey: serverKey, googleMapsBrowserKey: browserKey } = config;
  if (!config.mock && Boolean(serverKey) !== Boolean(browserKey)) {
    logger.warn('Google Maps Platform needs both a server and a browser key; using open data');
  } else if (serverKey && serverKey === browserKey) {
    logger.warn(
      config.nodeEnv === 'production'
        ? 'GOOGLE_MAPS_BROWSER_KEY equals the server key, which would become public; using open data'
        : 'The Google Maps browser key equals the server key, which /api/config makes public',
    );
  }

  // an override (even `null`) replaces the factory, which is then never called
  const pick = <T>(override: T | undefined, create: (ctx: ProviderContext) => T): T =>
    override === undefined ? create(ctx) : override;

  return {
    env: config,
    cache,
    logger,
    now,
    llm: pick(overrides.llm, createLlmProvider),
    places: pick(overrides.places, createPlacesProvider),
    routing: pick(overrides.routing, createRoutingProvider),
    weather: pick(overrides.weather, createWeatherProvider),
    geocoding: pick(overrides.geocoding, createGeocodingProvider),
    knowledge: pick(overrides.knowledge, createKnowledgeProvider),
    web: pick(overrides.web, createWebFetcher),
    search: pick(overrides.search, createSearchProvider),
    facts: pick(overrides.facts, createFactsProvider),
    events: pick(overrides.events, createEventsProvider),
  };
}

export function describeProviders(deps: AppDeps): NonNullable<PublicConfig['providers']> {
  return {
    places: deps.places.id,
    autocomplete: deps.places.autocompleteProviderId ?? deps.places.id,
    routing: deps.routing.id,
    weather: deps.weather.id,
    search: deps.search?.id,
  };
}

/** Credit for destination suggestions and geocoding on open data (Open-Meteo serves GeoNames). */
const GEONAMES_ATTRIBUTION = 'Place names from GeoNames (CC BY 4.0) via Open-Meteo';
/** The bundled country data is a derived database (see the notice inside the data files). */
const COUNTRY_DATA_ATTRIBUTION =
  'Country facts contain information from mledoze/countries, made available under the Open Database License (ODbL)';
const WIKIMEDIA_ATTRIBUTION =
  'Encyclopedia and travel guide text from Wikipedia and Wikivoyage (CC BY-SA 4.0)';

/** One entry per credit the providers in use ask for. Demo data needs none. */
export function providerAttributions(deps: AppDeps): string[] {
  if (deps.env.mock) return [];
  // providers that fall back on one another join their credits with a middle dot
  const split = (credit: string | undefined) => credit?.split(' · ') ?? [];
  const credits = [
    ...deps.places.attributions(),
    // under Google, OpenStreetMap still answers some suggestions and the opening hours in the EEA
    ...(isGoogleMode(deps.env) ? [OSM_ATTRIBUTION] : []),
    ...split(deps.routing.attribution?.()),
    ...split(deps.weather.attribution()),
    ...split(deps.events?.attribution()),
    ...(deps.geocoding.id === 'open' ? [GEONAMES_ATTRIBUTION] : []),
    // outside demo mode, country facts and encyclopedia text always come from these open sources
    COUNTRY_DATA_ATTRIBUTION,
    WIKIMEDIA_ATTRIBUTION,
  ];
  return [...new Set(credits.map((credit) => credit.trim()).filter(Boolean))];
}

/** What the browser may know. Only values that are public by design belong here. */
export function publicConfig(deps: AppDeps): PublicConfig {
  const { env } = deps;
  const google = isGoogleMode(env);
  const supabase = isSupabaseConfigured(env);
  return {
    mode: env.mock ? 'mock' : 'live',
    version: env.version,
    features: {
      llm: deps.llm !== null,
      googlePlaces: google,
      googleRoutes: google,
      googleWeather: google,
      googleMapsJs: google,
      supabase,
      webSearch: (deps.llm !== null && env.geminiSearchGrounding) || deps.search !== null,
      events: deps.events !== null,
      authRequired: env.authRequired && supabase,
    },
    placeDetailsUi: google && env.googleMapsEea ? 'google_ui_kit' : 'api',
    googleMaps:
      google && env.googleMapsBrowserKey
        ? { browserKey: env.googleMapsBrowserKey, mapId: env.googleMapsMapId, eea: env.googleMapsEea }
        : undefined,
    supabase:
      env.supabaseUrl && env.supabaseAnonKey
        ? { url: env.supabaseUrl, anonKey: env.supabaseAnonKey }
        : undefined,
    tiles: { url: env.tileUrl ?? OSM_TILES, attribution: env.tileAttribution ?? OSM_ATTRIBUTION },
    providers: describeProviders(deps),
    attributions: providerAttributions(deps),
    siteUrl: env.siteUrl,
  };
}
