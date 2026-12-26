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

/**
 * One setting as it was meant. `docker run --env-file` passes on a value in quotes with the quotes,
 * which every other reader of such a file takes off. Nothing at all counts as unset.
 */
export function setting(source: Source, name: string): string | undefined {
  const value = source[name]?.trim() ?? '';
  return (/^(["'])((?:(?!\1).)*)\1$/s.exec(value)?.[2] ?? value).trim() || undefined;
}

/** Parses the process environment into the typed `Env`. */
export function loadEnv(source: Source = process.env): Env {
  const problems: string[] = [];
  const nameOf = (names: string[]) => names.find((name) => setting(source, name));
  const read = (...names: string[]): string | undefined => {
    const name = nameOf(names);
    return name && setting(source, name);
  };
  /** `unclear`: what a word counts as that is neither yes nor no. */
  const flag = (name: string, fallback: boolean, unclear = fallback): boolean => {
    const word = read(name);
    if (word === undefined) return fallback;
    const value = parseFlag(word);
    if (value === undefined) problems.push(`${name} must be 1 or 0. Taken as ${unclear ? 1 : 0}.`);
    return value ?? unclear;
  };
  const address = (...names: string[]): string | undefined => {
    const value = read(...names);
    if (!value || (/^https?:\/\//i.test(value) && URL.canParse(value))) return value;
    problems.push(`${nameOf(names)} must be an address that starts with https:// or http://. Ignored.`);
    return undefined;
  };

  const autocomplete = read('GOOGLE_PLACES_AUTOCOMPLETE')?.toLowerCase() ?? 'auto';
  const autocompleteFlag = parseFlag(autocomplete);
  if (autocomplete !== 'auto' && autocompleteFlag === undefined) {
    problems.push('GOOGLE_PLACES_AUTOCOMPLETE must be auto, on or off. Taken as auto.');
  }

  const vercelHost = read('VERCEL_PROJECT_PRODUCTION_URL', 'VERCEL_URL');
  const siteUrl = address('PUBLIC_SITE_URL') ?? (vercelHost ? `https://${vercelHost}` : undefined);

  const supabaseKey = [
    'SUPABASE_PUBLISHABLE_KEY',
    'SUPABASE_ANON_KEY',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY',
    'VITE_SUPABASE_PUBLISHABLE_KEY',
    'VITE_SUPABASE_ANON_KEY',
  ].find((name) => {
    const key = read(name);
    if (!key || !isSecretSupabaseKey(key)) return key;
    problems.push(`${name} holds a secret key, and browsers are sent this one. Ignored.`);
    return false;
  });

  const asked = read('RATE_LIMIT_PER_MINUTE');
  const rate = Math.floor(Number(asked ?? 30));
  const rateLimitPerMinute = Number.isFinite(rate) ? Math.min(600, Math.max(1, rate)) : 30;
  if (asked && Number(asked) !== rateLimitPerMinute) {
    problems.push(`RATE_LIMIT_PER_MINUTE must be a number from 1 to 600. Using ${rateLimitPerMinute}.`);
  }
  // a Vercel deployment is a deployed app, whether or not anything says so
  const nodeEnv = read('NODE_ENV') ?? (read('VERCEL') ? 'production' : 'development');

  return {
    mock: flag('CICERONE_MOCK', false),
    geminiApiKey: read('GEMINI_API_KEY', 'GOOGLE_API_KEY', 'API_KEY'),
    geminiModelSmart: read('GEMINI_MODEL_SMART'),
    geminiModelFast: read('GEMINI_MODEL_FAST'),
    geminiSearchGrounding: flag('GEMINI_SEARCH_GROUNDING', true),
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
    supabaseUrl: address('SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL', 'VITE_SUPABASE_URL'),
    supabaseAnonKey: supabaseKey && read(supabaseKey),
    contact: read('CICERONE_CONTACT'),
    siteUrl: siteUrl?.replace(/\/+$/, ''),
    tileUrl: read('TILE_URL'),
    tileAttribution: read('TILE_ATTRIBUTION'),
    tavilyApiKey: read('TAVILY_API_KEY'),
    braveSearchApiKey: read('BRAVE_SEARCH_API_KEY'),
    ticketmasterApiKey: read('TICKETMASTER_API_KEY'),
    jinaApiKey: read('JINA_API_KEY'),
    openMeteoApiKey: read('OPEN_METEO_API_KEY'),
    photonUrl: address('PHOTON_URL'),
    nominatimUrl: address('NOMINATIM_URL'),
    overpassUrl: address('OVERPASS_URL'),
    osrmUrl: address('OSRM_URL'),
    valhallaUrl: address('VALHALLA_URL'),
    rateLimitPerMinute,
    // a guess that it was meant as a no would leave the paid calls open to everybody
    authRequired: flag('AUTH_REQUIRED', false, true),
    // and so is one that calls itself "staging" or "prod"
    nodeEnv: nodeEnv === 'development' || nodeEnv === 'test' ? nodeEnv : 'production',
    version: VERSION,
    problems,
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
