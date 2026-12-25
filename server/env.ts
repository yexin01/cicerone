import type { Env } from './types.ts';
import { VERSION } from './version.ts';

type Source = Record<string, string | undefined>;

const TRUE_WORDS = new Set(['1', 'true', 'yes', 'on']);
const FALSE_WORDS = new Set(['0', 'false', 'no', 'off']);

function parseFlag(value: string | undefined): boolean | undefined {
  const word = value?.toLowerCase();
  if (word === undefined) return undefined;
  if (TRUE_WORDS.has(word)) return true;
  if (FALSE_WORDS.has(word)) return false;
  return undefined;
}

/** The Supabase key is handed to browsers, so a secret or service-role key must never be accepted. */
function isSecretSupabaseKey(key: string): boolean {
  if (key.startsWith('sb_secret_')) return true;
  const payload = key.split('.')[1];
  if (!payload) return false;
  try {
    const claims = JSON.parse(atob(payload.replaceAll('-', '+').replaceAll('_', '/'))) as { role?: unknown };
    return claims.role === 'service_role';
  } catch {
    return false;
  }
}

/** Parses the process environment into the typed `Env`. Empty strings count as unset. */
export function loadEnv(source: Source = process.env): Env {
  const read = (...names: string[]): string | undefined => {
    for (const name of names) {
      const value = source[name]?.trim();
      if (value) return value;
    }
    return undefined;
  };
  const flag = (name: string, fallback: boolean) => parseFlag(read(name)) ?? fallback;

  const autocomplete = read('GOOGLE_PLACES_AUTOCOMPLETE')?.toLowerCase();
  const autocompleteFlag = parseFlag(autocomplete);

  const vercelHost = read('VERCEL_PROJECT_PRODUCTION_URL', 'VERCEL_URL');
  const siteUrl = read('PUBLIC_SITE_URL') ?? (vercelHost ? `https://${vercelHost}` : undefined);

  const supabaseKey = [
    'SUPABASE_PUBLISHABLE_KEY',
    'SUPABASE_ANON_KEY',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY',
    'VITE_SUPABASE_PUBLISHABLE_KEY',
    'VITE_SUPABASE_ANON_KEY',
  ]
    .map((name) => read(name))
    .find((key) => key !== undefined && !isSecretSupabaseKey(key));

  const rate = Math.floor(Number(read('RATE_LIMIT_PER_MINUTE') ?? Number.NaN));
  // a Vercel deployment is a deployed app, whether or not anything says so
  const nodeEnv = read('NODE_ENV') ?? (read('VERCEL') ? 'production' : undefined);

  return {
    mock: flag('CICERONE_MOCK', false),
    geminiApiKey: read('GEMINI_API_KEY', 'GOOGLE_API_KEY', 'API_KEY'),
    geminiModelSmart: read('GEMINI_MODEL_SMART'),
    geminiModelFast: read('GEMINI_MODEL_FAST'),
    geminiSearchGrounding: flag('GEMINI_SEARCH_GROUNDING', true),
    geminiMapsGrounding: flag('GEMINI_MAPS_GROUNDING', false),
    plannerGoogleGrounding: flag('PLANNER_GOOGLE_GROUNDING', false),
    googleMapsServerKey: read('GOOGLE_MAPS_API_KEY', 'GOOGLE_MAPS_SERVER_KEY'),
    googleMapsBrowserKey: read(
      'GOOGLE_MAPS_BROWSER_KEY',
      'VITE_GOOGLE_MAPS_API_KEY',
      'NEXT_PUBLIC_GOOGLE_MAPS_API_KEY',
    ),
    googleMapsMapId: read('GOOGLE_MAPS_MAP_ID'),
    googleMapsEea: flag('GOOGLE_MAPS_EEA', true),
    googlePlacesAutocomplete:
      autocompleteFlag === undefined ? 'auto' : autocompleteFlag === true ? 'on' : 'off',
    supabaseUrl: read('SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL', 'VITE_SUPABASE_URL'),
    supabaseAnonKey: supabaseKey,
    contact: read('CICERONE_CONTACT'),
    siteUrl: siteUrl?.replace(/\/+$/, ''),
    tileUrl: read('TILE_URL'),
    tileAttribution: read('TILE_ATTRIBUTION'),
    tavilyApiKey: read('TAVILY_API_KEY'),
    braveSearchApiKey: read('BRAVE_SEARCH_API_KEY'),
    ticketmasterApiKey: read('TICKETMASTER_API_KEY'),
    jinaApiKey: read('JINA_API_KEY'),
    openMeteoApiKey: read('OPEN_METEO_API_KEY'),
    photonUrl: read('PHOTON_URL'),
    nominatimUrl: read('NOMINATIM_URL'),
    overpassUrl: read('OVERPASS_URL'),
    osrmUrl: read('OSRM_URL'),
    valhallaUrl: read('VALHALLA_URL'),
    rateLimitPerMinute: Number.isFinite(rate) ? Math.min(600, Math.max(1, rate)) : 30,
    authRequired: flag('AUTH_REQUIRED', false),
    nodeEnv: nodeEnv === 'production' || nodeEnv === 'test' ? nodeEnv : 'development',
    version: VERSION,
  };
}

/**
 * Google mode needs both keys: Google content may only be shown on a Google map. One key for both
 * would publish the server key to every visitor, so a deployed app does not run Google that way.
 */
export function isGoogleMode(env: Env): boolean {
  const { googleMapsServerKey: server, googleMapsBrowserKey: browser } = env;
  if (env.nodeEnv === 'production' && server === browser) return false;
  return !env.mock && Boolean(server && browser);
}

export function isSupabaseConfigured(env: Env): boolean {
  return Boolean(env.supabaseUrl && env.supabaseAnonKey);
}
