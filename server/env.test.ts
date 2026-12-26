import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isGoogleMode, isSupabaseConfigured, loadEnv } from './env.ts';

const jwt = (role: string) => `x.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.y`;

describe('loadEnv', () => {
  it('has safe defaults for an empty environment', () => {
    const env = loadEnv({});
    expect(env).toMatchObject({
      mock: false,
      geminiSearchGrounding: true,
      plannerGoogleGrounding: false,
      googleMapsEea: true,
      googlePlacesAutocomplete: 'auto',
      rateLimitPerMinute: 30,
      authRequired: false,
      nodeEnv: 'development',
      version: '2.0.0',
    });
    expect(env.geminiApiKey).toBeUndefined();
    expect(env.siteUrl).toBeUndefined();
  });

  it('trims values and treats blank ones as unset', () => {
    const env = loadEnv({ GEMINI_API_KEY: '   ', GOOGLE_API_KEY: '  second  ', CICERONE_MOCK: '' });
    expect(env.geminiApiKey).toBe('second');
    expect(env.mock).toBe(false);
  });

  it.each(['1', 'true', 'YES', 'On'])('reads %s as true', (value) => {
    expect(loadEnv({ CICERONE_MOCK: value }).mock).toBe(true);
  });

  it.each(['0', 'false', 'No', 'OFF'])('reads %s as false', (value) => {
    expect(loadEnv({ GOOGLE_MAPS_EEA: value }).googleMapsEea).toBe(false);
  });

  it('keeps the default for a boolean it does not understand', () => {
    expect(loadEnv({ GOOGLE_MAPS_EEA: 'maybe' }).googleMapsEea).toBe(true);
  });

  it('rather asks for a sign-in than leave the paid calls open over a typo', () => {
    expect(loadEnv({ AUTH_REQUIRED: 'ture' }).authRequired).toBe(true);
    expect(loadEnv({ AUTH_REQUIRED: '0' }).authRequired).toBe(false);
  });

  it('reads values in quotes, which Docker passes on as they stand in an env file', () => {
    expect(
      loadEnv({
        GEMINI_API_KEY: '"key"',
        AUTH_REQUIRED: "'1'",
        TILE_ATTRIBUTION: '"Maps" by "us"',
        JINA_API_KEY: '""',
      }),
    ).toMatchObject({
      geminiApiKey: 'key',
      authRequired: true,
      tileAttribution: '"Maps" by "us"',
      jinaApiKey: undefined,
    });
  });

  it('says which settings it could not use, and never what they hold', () => {
    expect(loadEnv({ AUTH_REQUIRED: '1', RATE_LIMIT_PER_MINUTE: '30' }).problems).toEqual([]);
    const env = loadEnv({
      AUTH_REQUIRED: 'ture',
      GOOGLE_PLACES_AUTOCOMPLETE: 'maybe',
      RATE_LIMIT_PER_MINUTE: 'lots',
      VITE_SUPABASE_URL: 'demo.supabase.co',
      SUPABASE_ANON_KEY: 'sb_secret_abc',
      NOMINATIM_URL: 'nominatim:8080',
    });
    expect(env.problems.map((problem) => problem.split(' ')[0]).sort()).toEqual([
      'AUTH_REQUIRED',
      'GOOGLE_PLACES_AUTOCOMPLETE',
      'NOMINATIM_URL',
      'RATE_LIMIT_PER_MINUTE',
      'SUPABASE_ANON_KEY',
      'VITE_SUPABASE_URL',
    ]);
    expect(env.problems.join()).not.toContain('sb_secret_abc');
    // unusable addresses are as good as none: the library for accounts throws at the first of these
    expect(env).toMatchObject({ supabaseUrl: undefined, nominatimUrl: undefined });
  });

  it('follows the Gemini key fallbacks, including the legacy name', () => {
    expect(loadEnv({ API_KEY: 'legacy' }).geminiApiKey).toBe('legacy');
    expect(loadEnv({ API_KEY: 'legacy', GOOGLE_API_KEY: 'google' }).geminiApiKey).toBe('google');
    expect(loadEnv({ GOOGLE_API_KEY: 'google', GEMINI_API_KEY: 'gemini' }).geminiApiKey).toBe('gemini');
  });

  it('follows the Maps key fallbacks', () => {
    expect(loadEnv({ GOOGLE_MAPS_SERVER_KEY: 's', NEXT_PUBLIC_GOOGLE_MAPS_API_KEY: 'next' })).toMatchObject({
      googleMapsServerKey: 's',
      googleMapsBrowserKey: 'next',
    });
    expect(
      loadEnv({
        GOOGLE_MAPS_API_KEY: 'server',
        GOOGLE_MAPS_SERVER_KEY: 's',
        VITE_GOOGLE_MAPS_API_KEY: 'vite',
        NEXT_PUBLIC_GOOGLE_MAPS_API_KEY: 'next',
      }),
    ).toMatchObject({ googleMapsServerKey: 'server', googleMapsBrowserKey: 'vite' });
  });

  it('accepts the names of the existing deployment for Supabase', () => {
    const env = loadEnv({
      NEXT_PUBLIC_SUPABASE_URL: 'https://demo.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-key',
    });
    expect(env).toMatchObject({ supabaseUrl: 'https://demo.supabase.co', supabaseAnonKey: 'anon-key' });
    expect(isSupabaseConfigured(env)).toBe(true);
    expect(
      loadEnv({ VITE_SUPABASE_URL: 'https://old.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'k' }),
    ).toMatchObject({ supabaseUrl: 'https://old.supabase.co', supabaseAnonKey: 'k' });
  });

  it('never takes a secret Supabase key for the public one', () => {
    expect(loadEnv({ SUPABASE_PUBLISHABLE_KEY: 'sb_secret_abc' }).supabaseAnonKey).toBeUndefined();
    expect(
      loadEnv({ SUPABASE_ANON_KEY: jwt('service_role'), VITE_SUPABASE_ANON_KEY: jwt('anon') })
        .supabaseAnonKey,
    ).toBe(jwt('anon'));
  });

  it('derives the site URL from Vercel variables', () => {
    expect(loadEnv({ VERCEL_URL: 'a.vercel.app' }).siteUrl).toBe('https://a.vercel.app');
    expect(
      loadEnv({ VERCEL_URL: 'a.vercel.app', VERCEL_PROJECT_PRODUCTION_URL: 'trip.example' }).siteUrl,
    ).toBe('https://trip.example');
    expect(loadEnv({ PUBLIC_SITE_URL: 'https://own.example/' }).siteUrl).toBe('https://own.example');
  });

  it('clamps the rate limit', () => {
    expect(loadEnv({ RATE_LIMIT_PER_MINUTE: '0' }).rateLimitPerMinute).toBe(1);
    expect(loadEnv({ RATE_LIMIT_PER_MINUTE: '9999' }).rateLimitPerMinute).toBe(600);
    expect(loadEnv({ RATE_LIMIT_PER_MINUTE: 'lots' }).rateLimitPerMinute).toBe(30);
  });

  it('parses the autocomplete switch', () => {
    expect(loadEnv({ GOOGLE_PLACES_AUTOCOMPLETE: 'ON' }).googlePlacesAutocomplete).toBe('on');
    expect(loadEnv({ GOOGLE_PLACES_AUTOCOMPLETE: '0' }).googlePlacesAutocomplete).toBe('off');
    expect(loadEnv({ GOOGLE_PLACES_AUTOCOMPLETE: 'x' }).googlePlacesAutocomplete).toBe('auto');
  });

  it('reads what .env.example explains, and nothing else', () => {
    const read = new Set(['PORT', 'TRUST_PROXY']); // by the standalone server
    const note = (_env: object, name: string | symbol) => void read.add(String(name));
    loadEnv(new Proxy({}, { get: note }));
    const example = readFileSync('.env.example', 'utf8');
    const explained = new Set(example.match(/\b(?:[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|PORT)\b/g));
    // Vercel sets its own
    expect([...read].filter((name) => !name.startsWith('VERCEL')).sort()).toEqual([...explained].sort());
  });

  it('needs both Maps keys for Google mode, and no demo mode', () => {
    const keys = { GOOGLE_MAPS_API_KEY: 's', GOOGLE_MAPS_BROWSER_KEY: 'b' };
    expect(isGoogleMode(loadEnv(keys))).toBe(true);
    expect(isGoogleMode(loadEnv({ GOOGLE_MAPS_API_KEY: 's' }))).toBe(false);
    expect(isGoogleMode(loadEnv({ ...keys, CICERONE_MOCK: '1' }))).toBe(false);
    const shared = { GOOGLE_MAPS_API_KEY: 'k', GOOGLE_MAPS_BROWSER_KEY: 'k' };
    expect(isGoogleMode(loadEnv(shared))).toBe(true);
    // deployed, the one key would be published to every visitor
    expect(isGoogleMode(loadEnv({ ...shared, NODE_ENV: 'production' }))).toBe(false);
    expect(isGoogleMode(loadEnv({ ...shared, NODE_ENV: 'staging' }))).toBe(false);
    expect(isGoogleMode(loadEnv({ ...shared, VERCEL: '1' }))).toBe(false);
  });
});
