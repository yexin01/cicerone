/** Destinations that share their name with a better-known place, and ones that are whole countries. */
import { describe, expect, it, vi } from 'vitest';
import type { BriefRequest } from '../../../shared/api.ts';
import type { LatLng } from '../../../shared/schemas.ts';
import { createMockSearch } from '../../providers/search/mock.ts';
import { createTestDeps, type TestDepsOverrides } from '../../testing.ts';
import type { GeocodeResult, KnowledgeProvider, WebSearchProvider } from '../../types.ts';
import { stubLlm } from './__fixtures__/stubs.ts';
import { buildBrief } from './brief.ts';

const PARIS_FR = { lat: 48.86, lng: 2.35 };
const PARIS_TX = { lat: 33.66, lng: -95.55 };

const result = (displayName: string, location: LatLng, countryCode: string): GeocodeResult => ({
  name: displayName.split(',')[0] ?? '',
  displayName,
  location,
  countryCode,
});

const BOTH = [
  result('Paris, Île-de-France, France', PARIS_FR, 'FR'),
  result('Paris, Texas, United States', PARIS_TX, 'US'),
];

/** An encyclopedia that, like the real one, only knows the famous Paris by its bare name. */
function knowledge(): KnowledgeProvider {
  const demo = createTestDeps().knowledge;
  return {
    ...demo,
    summary: (title) =>
      Promise.resolve(
        title === 'Paris'
          ? {
              title,
              extract: 'Capital of France.',
              url: 'https://en.wikipedia.org/wiki/Paris',
              lang: 'en',
              location: PARIS_FR,
            }
          : null,
      ),
    travelGuide: (title) =>
      Promise.resolve(
        title === 'Paris'
          ? {
              title,
              url: 'https://en.wikivoyage.org/wiki/Paris',
              sections: { Understand: 'The Louvre.' },
            }
          : null,
      ),
  };
}

/** A geocoder that, like several real ones, finds nothing for "City, Region". */
function setup(overrides: TestDepsOverrides = {}) {
  const stub = stubLlm();
  const base = createTestDeps();
  const deps = createTestDeps({
    llm: stub.llm,
    search: null,
    env: { geminiSearchGrounding: false },
    knowledge: knowledge(),
    geocoding: { ...base.geocoding, geocode: (q) => Promise.resolve(q.query === 'Paris' ? BOTH : []) },
    ...overrides,
  });
  return { deps, ...stub };
}

async function brief(req: BriefRequest, overrides: TestDepsOverrides = {}) {
  const run = setup(overrides);
  const { brief: stored } = await buildBrief(run.deps, req, new AbortController().signal);
  return { stored, prompt: run.objects[0]?.prompt ?? '' };
}

const cited = (stored: { sources?: { url: string }[] }) => (stored.sources ?? []).map((s) => s.url);

describe('a destination that shares its name', () => {
  it('takes the result in the named region, not the best-known one', async () => {
    const { stored } = await brief({ destination: 'Paris, Texas' });
    expect(stored.countryCode).toBe('US');
  });

  it('does not borrow the guide of the better-known place', async () => {
    const { stored, prompt } = await brief({ destination: 'Paris, Texas' });
    expect(cited(stored)).toEqual([]);
    expect(prompt).not.toContain('Louvre');
  });

  it('uses the short title when it is the same place', async () => {
    const { stored, prompt } = await brief({ destination: 'Paris, France' });
    expect(cited(stored)).toContain('https://en.wikivoyage.org/wiki/Paris');
    expect(prompt).toContain('Louvre');
  });

  it('checks a bare name against the trip’s own position', async () => {
    const { stored } = await brief({ destination: 'Paris', countryCode: 'US', location: PARIS_TX });
    expect(cited(stored)).toEqual([]);
  });

  it('searches for what the traveler typed', async () => {
    const demo = createMockSearch();
    const search = vi.fn((q: Parameters<WebSearchProvider['search']>[0]) => demo.search(q));
    await brief({ destination: 'Paris, Texas' }, { search: { id: 'tavily', search } });
    expect(search.mock.calls.map(([q]) => q.query)).toEqual([
      expect.stringContaining('Paris, Texas closures') as unknown,
      expect.stringContaining('Paris, Texas events') as unknown,
    ]);
  });
});

describe('a whole country', () => {
  const geocoding = {
    ...createTestDeps().geocoding,
    geocode: () => Promise.resolve([result('United States', { lat: 39, lng: -98 }, 'US')]),
    timeZone: () => Promise.resolve('America/Chicago'),
  };

  it('has no single time zone to show', async () => {
    const { stored } = await brief({ destination: 'United States' }, { geocoding });
    expect(stored.countryName).toBe('United States');
    expect(stored.timeZone).toBeUndefined();
  });

  it('does not take the zone away from a city', async () => {
    const { stored } = await brief({ destination: 'Chicago' }, { geocoding });
    expect(stored.timeZone).toBe('America/Chicago');
  });
});
