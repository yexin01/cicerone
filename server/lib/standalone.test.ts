import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { isGoogleMode, loadEnv } from '../env.ts';
import { standaloneDefaults } from './standalone.ts';

/** The file the README says to copy to .env.local, as Node reads it. */
const example = () =>
  parseEnv(readFileSync(new URL('../../.env.example', import.meta.url), 'utf8')) as Record<string, string>;

describe('standaloneDefaults', () => {
  it('listens on 3000 with the settings of an unedited .env.example', () => {
    expect(standaloneDefaults(example()).port).toBe(3000);
    expect(standaloneDefaults({}).port).toBe(3000);
    expect(standaloneDefaults({ PORT: '8080' }).port).toBe(8080);
    expect(standaloneDefaults({ PORT: '"8080"' }).port).toBe(8080);
  });

  it('finds nothing to complain about in an unedited .env.example', () => {
    expect(loadEnv(example()).problems).toEqual([]);
  });

  it.each([{}, { NODE_ENV: '' }])('never publishes one key as server and browser key (%o)', (set) => {
    const env = { ...set, GOOGLE_MAPS_API_KEY: 'same', GOOGLE_MAPS_BROWSER_KEY: 'same' };
    standaloneDefaults(env);
    expect(isGoogleMode(loadEnv(env))).toBe(false);
  });

  it('keeps a NODE_ENV that was chosen', () => {
    const env = { NODE_ENV: 'development' };
    standaloneDefaults(env);
    expect(loadEnv(env).nodeEnv).toBe('development');
  });
});
