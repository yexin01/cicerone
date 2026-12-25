/**
 * Provider selection (the mode table of the architecture) and the public configuration. Live
 * provider modules are replaced, so these tests do not depend on how they are implemented.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PublicConfigSchema } from '../shared/api.ts';
import { buildDeps, describeProviders, publicConfig } from './deps.ts';
import { loadEnv } from './env.ts';
import { createLogger } from './lib/logger.ts';
import { createTestDeps } from './testing.ts';
import type { AppDeps } from './types.ts';

const live = vi.hoisted(() => {
  const fail = () => Promise.reject(new Error('unavailable'));
  const fake = (id: string, extra: object = {}) => ({
    id,
    searchText: fail,
    getDetails: fail,
    autocomplete: fail,
    resolvePhoto: fail,
    attributions: () => [id],
    computeLeg: fail,
    computeMatrix: fail,
    getDaily: fail,
    attribution: () => id,
    ...extra,
  });
  return { fake, gemini: vi.fn(), googlePlaces: vi.fn() };
});

vi.mock('./providers/llm/gemini.ts', () => ({ createGeminiProvider: live.gemini }));
vi.mock('./providers/places/google.ts', () => ({ createGooglePlaces: live.googlePlaces }));
vi.mock('./providers/places/osm.ts', () => ({ createOsmPlaces: () => live.fake('osm') }));
vi.mock('./providers/routing/google.ts', () => ({ createGoogleRouting: () => live.fake('google') }));
vi.mock('./providers/routing/osrm.ts', () => ({ createOsrmRouting: () => live.fake('osrm') }));
vi.mock('./providers/routing/valhalla.ts', () => ({ createValhallaRouting: () => live.fake('valhalla') }));
vi.mock('./providers/weather/google.ts', () => ({ createGoogleWeather: () => live.fake('google') }));
vi.mock('./providers/weather/openMeteo.ts', () => ({
  createOpenMeteoWeather: () => live.fake('open-meteo', { getDaily: () => Promise.resolve([]) }),
}));

const build = (source: Record<string, string>) =>
  buildDeps(loadEnv(source), { logger: createLogger({ level: 'silent' }) });

const KEYS = { GOOGLE_MAPS_API_KEY: 'maps-server-key', GOOGLE_MAPS_BROWSER_KEY: 'maps-browser-key' };

beforeEach(() => {
  live.gemini.mockReturnValue({ id: 'gemini' });
  live.googlePlaces.mockImplementation((_ctx: unknown, opts: { content: string; autocomplete: boolean }) =>
    live.fake('google', {
      content: opts.content,
      autocompleteProviderId: opts.autocomplete ? 'google' : undefined,
    }),
  );
});

describe('provider selection', () => {
  it('uses mocks for everything in demo mode, even with keys', () => {
    const deps = build({ CICERONE_MOCK: '1', GEMINI_API_KEY: 'k', TAVILY_API_KEY: 't', ...KEYS });
    expect(describeProviders(deps)).toEqual({
      places: 'mock',
      autocomplete: 'mock',
      routing: 'mock',
      weather: 'mock',
      search: 'mock',
    });
    expect([deps.llm?.id, deps.geocoding.id, deps.events?.id]).toEqual(['mock', 'mock', 'mock']);
    expect(live.gemini).not.toHaveBeenCalled();
  });

  it.each([
    ['no Maps keys', {}],
    ['only the server key', { GOOGLE_MAPS_API_KEY: 's' }],
    ['only the browser key', { GOOGLE_MAPS_BROWSER_KEY: 'b' }],
  ])('uses open data with %s', (_name, source) => {
    const deps = build(source);
    expect(describeProviders(deps)).toEqual({
      places: 'osm',
      autocomplete: 'osm',
      routing: 'osrm',
      weather: 'open-meteo',
      search: undefined,
    });
    expect(deps.geocoding.id).toBe('open');
    expect(deps.llm).toBeNull();
    expect(deps.events).toBeNull();
    expect(live.googlePlaces).not.toHaveBeenCalled();
  });

  it('keeps only references and open autocomplete in the EEA (the default)', () => {
    const deps = build(KEYS);
    expect(deps.places.content).toBe('reference');
    expect(describeProviders(deps)).toMatchObject({
      places: 'google',
      autocomplete: 'osm',
      routing: 'google',
      weather: 'google',
    });
  });

  it('can switch Google autocomplete on in the EEA', () => {
    const deps = build({ ...KEYS, GOOGLE_PLACES_AUTOCOMPLETE: 'on' });
    expect(describeProviders(deps)).toMatchObject({ places: 'google', autocomplete: 'google' });
  });

  it('uses full Google content outside the EEA', () => {
    const deps = build({ ...KEYS, GOOGLE_MAPS_EEA: '0' });
    expect(deps.places.content).toBe('full');
    expect(describeProviders(deps)).toMatchObject({ places: 'google', autocomplete: 'google' });
  });

  it('creates Gemini when a key is set', () => {
    expect(build({ GEMINI_API_KEY: 'k' }).llm?.id).toBe('gemini');
  });

  it('picks a web search provider by key', () => {
    expect(build({ BRAVE_SEARCH_API_KEY: 'b' }).search?.id).toBe('brave');
    expect(build({ BRAVE_SEARCH_API_KEY: 'b', TAVILY_API_KEY: 't' }).search?.id).toBe('tavily');
    expect(build({ TICKETMASTER_API_KEY: 'k' }).events?.id).toBe('ticketmaster');
  });

  it('falls back to estimates when routing services fail', async () => {
    const points = { origin: { location: { lat: 41.89, lng: 12.49 } }, modes: ['walk' as const] };
    for (const source of [{}, KEYS]) {
      const options = await build(source).routing.computeLeg({
        ...points,
        destination: { location: { lat: 41.9, lng: 12.48 } },
      });
      expect(options[0]?.source).toBe('estimate');
    }
  });

  it('never calls a factory whose provider is overridden, even with null', () => {
    const deps = createTestDeps({ llm: null, search: null, events: null });
    expect([deps.llm, deps.search, deps.events]).toEqual([null, null, null]);
  });
});

describe('provider credits', () => {
  // the fakes credit themselves by id; providers that fall back on one another join their credits
  it('lists every credit of the providers in use once', () => {
    const open = publicConfig(build({})).attributions ?? [];
    expect(open).toEqual(
      expect.arrayContaining(['osm', 'open-meteo', 'Place names from GeoNames (CC BY 4.0) via Open-Meteo']),
    );
    expect(new Set(open).size).toBe(open.length);
    expect(open.some((credit) => credit.includes(' · '))).toBe(false);

    const google = publicConfig(build(KEYS)).attributions ?? [];
    // OpenStreetMap still answers some suggestions and, in the EEA, the opening hours
    expect(google).toEqual(expect.arrayContaining(['google', 'open-meteo', '© OpenStreetMap contributors']));
    // country facts and encyclopedia text come from open sources in every live mode
    for (const credits of [open, google]) {
      expect(credits.some((credit) => credit.includes('Open Database License'))).toBe(true);
      expect(credits.some((credit) => credit.includes('Wikipedia'))).toBe(true);
    }
    expect(new Set(google).size).toBe(google.length);
  });

  it('asks for none in demo mode', () => {
    expect(publicConfig(build({ CICERONE_MOCK: '1', ...KEYS })).attributions).toEqual([]);
  });
});

describe('publicConfig', () => {
  const secrets = {
    GEMINI_API_KEY: 'secret-gemini',
    GOOGLE_MAPS_API_KEY: 'secret-maps-server',
    TAVILY_API_KEY: 'secret-tavily',
    BRAVE_SEARCH_API_KEY: 'secret-brave',
    TICKETMASTER_API_KEY: 'secret-ticketmaster',
    JINA_API_KEY: 'secret-jina',
    OPEN_METEO_API_KEY: 'secret-open-meteo',
  };
  const shared = {
    GOOGLE_MAPS_BROWSER_KEY: 'public-maps-browser',
    GOOGLE_MAPS_MAP_ID: 'map-id',
    SUPABASE_URL: 'https://demo.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_demo',
    PUBLIC_SITE_URL: 'https://trip.example',
  };
  const check = (deps: AppDeps) => {
    const config = publicConfig(deps);
    PublicConfigSchema.parse(config);
    expect(JSON.stringify(config)).not.toContain('secret-');
    return config;
  };

  it('describes demo mode', () => {
    const config = check(build({ ...secrets, ...shared, CICERONE_MOCK: '1' }));
    expect(config).toMatchObject({
      mode: 'mock',
      placeDetailsUi: 'api',
      features: { llm: true, googlePlaces: false, googleMapsJs: false, webSearch: true, events: true },
    });
    expect(config.googleMaps).toBeUndefined();
    expect(config.tiles?.url).toBe('https://tile.openstreetmap.org/{z}/{x}/{y}.png');
    expect(config.tiles?.attribution).toContain('OpenStreetMap');
  });

  it('describes Google mode in and outside the EEA', () => {
    const eea = check(build({ ...secrets, ...shared }));
    expect(eea).toMatchObject({
      mode: 'live',
      placeDetailsUi: 'google_ui_kit',
      googleMaps: { browserKey: 'public-maps-browser', mapId: 'map-id', eea: true },
      features: {
        googlePlaces: true,
        googleRoutes: true,
        googleWeather: true,
        googleMapsJs: true,
        supabase: true,
        webSearch: true,
      },
      supabase: { url: 'https://demo.supabase.co', anonKey: 'sb_publishable_demo' },
      siteUrl: 'https://trip.example',
    });
    const elsewhere = check(build({ ...secrets, ...shared, GOOGLE_MAPS_EEA: '0' }));
    expect(elsewhere).toMatchObject({ placeDetailsUi: 'api', googleMaps: { eea: false } });
  });

  it('hides the Google map when only one key is set', () => {
    const config = check(build({ GOOGLE_MAPS_BROWSER_KEY: 'public-maps-browser' }));
    expect(config.googleMaps).toBeUndefined();
    expect(config.features).toMatchObject({ llm: false, googleMapsJs: false, supabase: false });
    expect(config.features.webSearch).toBe(false);
  });

  it('offers web search through a search key without a model', () => {
    expect(publicConfig(build({ TAVILY_API_KEY: 't' })).features.webSearch).toBe(true);
    const off = createTestDeps({ search: null, env: { geminiSearchGrounding: false } });
    expect(publicConfig(off).features.webSearch).toBe(false);
  });

  it('requires sign-in only when Supabase is there to do it', () => {
    expect(publicConfig(build({ AUTH_REQUIRED: '1' })).features.authRequired).toBe(false);
    expect(publicConfig(build({ AUTH_REQUIRED: '1', ...shared })).features.authRequired).toBe(true);
  });

  it('uses a custom tile server', () => {
    const config = publicConfig(build({ TILE_URL: 'https://tiles.example/{z}/{x}/{y}.png' }));
    expect(config.tiles?.url).toBe('https://tiles.example/{z}/{x}/{y}.png');
  });
});
