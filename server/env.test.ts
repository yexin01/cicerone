import { describe, expect, it } from 'vitest';
import { isGoogleMode, isSupabaseConfigured, loadEnv } from './env.ts';

const jwt = (role: string) => `x.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.y`;

describe('loadEnv', () => {
  it('has safe defaults for an empty environment', () => {
    const env = loadEnv({});
    expect(env).toMatchObject({
      mock: false,
      geminiSearchGrounding: true,
      geminiMapsGrounding: false,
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
    expect(loadEnv({ VITE_SUPABASE_URL: 'u', VITE_SUPABASE_PUBLISHABLE_KEY: 'k' })).toMatchObject({
      supabaseUrl: 'u',
      supabaseAnonKey: 'k',
    });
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

  it('needs both Maps keys for Google mode, and no demo mode', () => {
    const keys = { GOOGLE_MAPS_API_KEY: 's', GOOGLE_MAPS_BROWSER_KEY: 'b' };
    expect(isGoogleMode(loadEnv(keys))).toBe(true);
    expect(isGoogleMode(loadEnv({ GOOGLE_MAPS_API_KEY: 's' }))).toBe(false);
    expect(isGoogleMode(loadEnv({ ...keys, CICERONE_MOCK: '1' }))).toBe(false);
    const shared = { GOOGLE_MAPS_API_KEY: 'k', GOOGLE_MAPS_BROWSER_KEY: 'k' };
    expect(isGoogleMode(loadEnv(shared))).toBe(true);
    // deployed, the one key would be published to every visitor
    expect(isGoogleMode(loadEnv({ ...shared, NODE_ENV: 'production' }))).toBe(false);
    expect(isGoogleMode(loadEnv({ ...shared, VERCEL: '1' }))).toBe(false);
  });
});
