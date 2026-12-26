import { afterEach, describe, expect, it, vi } from 'vitest';
import { InspireResponseSchema, type InspireRequest } from '../../../shared/api.ts';
import { createDefaultProfile } from '../../../shared/profile.ts';
import { createMockGeocoding } from '../../providers/geocoding/mock.ts';
import { createTestDeps, type TestDepsOverrides } from '../../testing.ts';
import { LlmError, type AppDeps, type GeocodeResult, type GeocodingProvider } from '../../types.ts';
import { stubLlm } from './__fixtures__/stubs.ts';
import { inspire, monthOf } from './inspire.ts';

const idea = (destination: string, country?: string, extra: object = {}) => ({
  destination,
  country,
  tagline: `${destination} tagline`,
  why: `${destination} suits you.`,
  ...extra,
});

function setup(ideas: object[], overrides: TestDepsOverrides = {}) {
  const stub = stubLlm({ object: () => ({ ideas }) });
  return { deps: createTestDeps({ llm: stub.llm, ...overrides }), ...stub };
}

async function run(deps: AppDeps, req: InspireRequest = {}) {
  const result = await inspire(deps, req, new AbortController().signal);
  expect(InspireResponseSchema.safeParse(result).error).toBeUndefined();
  return result.ideas;
}

const names = (ideas: { destination: string }[]) => ideas.map((i) => i.destination);

/** The demo geocoder, with `answers` for particular queries. */
function geocoder(answers: Record<string, GeocodeResult[] | 'fail'>) {
  const demo = createMockGeocoding();
  const queries: string[] = [];
  const geocoding: GeocodingProvider = {
    ...demo,
    geocode(q) {
      queries.push(q.query);
      const answer = answers[q.query];
      if (answer === 'fail') return Promise.reject(new Error('down'));
      return answer ? Promise.resolve(answer) : demo.geocode(q);
    },
  };
  return { geocoding, queries };
}

const at = (name: string, lat: number, lng: number, countryCode?: string): GeocodeResult => ({
  name,
  displayName: name,
  location: { lat, lng },
  countryCode,
});

afterEach(() => vi.useRealTimers());

describe('inspire', () => {
  it('adds coordinates, a picture and a weather line from data, not from the model', async () => {
    const { deps } = setup([
      idea('Lisbon', 'Portugal', {
        estimatedDailyBudget: 94.6,
        currency: 'eur',
        bestFor: ['food', 'food', 'views'],
        weatherNote: 'Always 30 degrees and sunny.',
        imageUrl: 'https://model.example/x.jpg',
        location: { lat: 0, lng: 0 },
      }),
    ]);
    const [first] = await run(deps, { when: '2027-05' });
    expect(first).toEqual({
      destination: 'Lisbon',
      country: 'Portugal',
      tagline: 'Lisbon tagline',
      why: 'Lisbon suits you.',
      bestFor: ['food', 'views'],
      estimatedDailyBudget: 95,
      currency: 'EUR',
      location: { lat: 38.7223, lng: -9.1393 },
      imageUrl: '/demo/city.svg',
      weatherNote: expect.stringMatching(/^Typical for May: days around \d+°C/) as unknown,
    });
  });

  it('keeps temperatures and forecasts out of the model’s words', async () => {
    const { deps } = setup([
      idea('Lisbon', 'Portugal', {
        tagline: 'A steady 25°C',
        why: 'Great seafood. Expect 27 degrees. Rain is expected in May.',
      }),
    ]);
    const [first] = await run(deps);
    expect(first).toMatchObject({ tagline: 'Lisbon, Portugal', why: 'Great seafood.' });
    expect(first?.weatherNote).toBeUndefined();
  });

  it('tells the model what was asked for', async () => {
    const { deps, objects } = setup([]);
    await run(deps, {
      vibe: 'quiet and green',
      when: '2027-09-12',
      durationDays: 5,
      budgetAmount: 1200,
      currency: 'gbp',
      origin: 'Manchester',
      interests: ['nature'],
      exclude: ['Porto'],
      profile: { ...createDefaultProfile(), preferences: { mobility: 'wheelchair', language: 'fr' } },
    });
    expect(objects).toHaveLength(1);
    expect(objects[0]).toMatchObject({ purpose: 'brief.inspire', tier: 'smart' });
    const prompt = objects[0]?.prompt ?? '';
    for (const part of [
      'quiet and green',
      'September 2027',
      '£1,200',
      'Manchester',
      'nature',
      'wheelchair',
    ]) {
      expect(prompt).toContain(part);
    }
    expect(prompt).toContain('"exclude":["Porto"]');
    expect(prompt).toContain('per person per day in GBP');
    expect(prompt).toContain('in French');
  });

  it('never brings back an excluded destination, however it is spelled, or the origin', async () => {
    const { deps } = setup([
      idea('Rome', 'Italy'),
      idea('Roma'),
      idea('ROME (Lazio)'),
      idea('Kyoto, Japan', 'Japan'),
      idea('Porto', 'Portugal'),
      idea('Lisbon', 'Portugal'),
    ]);
    const ideas = await run(deps, { exclude: ['Rome, Italy', 'kyoto'], origin: 'Porto, Portugal' });
    expect(names(ideas)).toEqual(['Lisbon']);
  });

  it('catches another spelling of an excluded place through the geocoder', async () => {
    const { deps } = setup([idea('Lisboa')]);
    expect(await run(deps, { exclude: ['Lisbon'] })).toEqual([]);
  });

  it('keeps one of two names for the same place', async () => {
    const { deps } = setup([idea('Lisbon'), idea('Lisboa'), idea('lisbon'), idea('Porto')]);
    expect(names(await run(deps))).toEqual(['Lisbon', 'Porto']);
  });

  it('drops ideas that cannot be found', async () => {
    const { geocoding } = geocoder({ Atlantis: [], Narnia: 'fail' });
    const { deps } = setup([idea('Atlantis'), idea('Narnia'), idea('Porto')], { geocoding });
    expect(names(await run(deps))).toEqual(['Porto']);
  });

  it('does not take a street of that name for the place', async () => {
    const { geocoding } = geocoder({ Shangrila: [{ ...at('Shangrila', 51, 0), kind: 'street' }] });
    const { deps } = setup([idea('Shangrila'), idea('Porto')], { geocoding });
    expect(names(await run(deps))).toEqual(['Porto']);
  });

  it('says so when the map service is down, rather than finding nothing', async () => {
    const { geocoding } = geocoder({ Atlantis: 'fail', Narnia: 'fail' });
    const { deps } = setup([idea('Atlantis'), idea('Narnia')], { geocoding });
    await expect(run(deps)).rejects.toMatchObject({ code: 'upstream_error' });
  });

  it('takes the match in the right country, or drops the idea', async () => {
    const { geocoding, queries } = geocoder({
      'Valencia, Spain': [at('Valencia', 10.16, -68, 'VE'), at('Valencia', 39.47, -0.38, 'ES')],
      'Toledo, Spain': [at('Toledo', 41.65, -83.54, 'US')],
      Toledo: [at('Toledo', 41.65, -83.54, 'US')],
    });
    const { deps } = setup([idea('Valencia', 'Spain'), idea('Toledo', 'Spain')], { geocoding });
    const ideas = await run(deps);
    expect(names(ideas)).toEqual(['Valencia']);
    expect(ideas[0]?.location).toEqual({ lat: 39.47, lng: -0.38 });
    expect(queries).toContain('Toledo');
  });

  it('returns six at most and looks up no more than it has to', async () => {
    const many = ['Rome', 'Lisbon', 'Tokyo', 'Porto', 'Kyoto', 'Barcelona', 'Prague', 'Berlin', 'Paris'];
    const { geocoding, queries } = geocoder({});
    const { deps } = setup(
      [...many, 'London', 'Florence', 'Venice'].map((n) => idea(n)),
      { geocoding },
    );
    expect(names(await run(deps))).toEqual(many.slice(0, 6));
    expect(queries).toHaveLength(9);
  });

  it('keeps an idea whose picture or weather is missing', async () => {
    const base = createTestDeps();
    const { deps } = setup([idea('Lisbon')], {
      weather: { id: 'mock', getDaily: () => Promise.reject(new Error('down')), attribution: () => '' },
      knowledge: {
        ...base.knowledge,
        summary: () =>
          Promise.resolve({
            title: 'Lisbon, Ohio',
            extract: 'A village.',
            url: 'https://en.wikipedia.org/wiki/Lisbon,_Ohio',
            lang: 'en',
            thumbnailUrl: 'https://upload.wikimedia.org/x.jpg',
            location: { lat: 40.77, lng: -80.77 },
          }),
      },
    });
    const [first] = await run(deps, { when: '2027-05' });
    expect(first?.destination).toBe('Lisbon');
    expect(first?.imageUrl).toBeUndefined();
    expect(first?.weatherNote).toBeUndefined();
  });

  it('gives an island the weather of its coast, not of the mountain in its middle', async () => {
    const tenerife = { south: 28, west: -16.92, north: 28.59, east: -16.12 };
    const lisbon = { south: 38.69, west: -9.23, north: 38.8, east: -9.09 };
    const { geocoding } = geocoder({
      'Tenerife, Spain': [{ ...at('Tenerife', 28.29, -16.62, 'ES'), kind: 'region', boundingBox: tenerife }],
      'Lisbon, Portugal': [{ ...at('Lisbon', 38.72, -9.14, 'PT'), kind: 'city', boundingBox: lisbon }],
    });
    const { weather } = createTestDeps();
    const getDaily = vi.fn((q: Parameters<typeof weather.getDaily>[0]) => weather.getDaily(q));
    const { deps } = setup([idea('Tenerife', 'Spain'), idea('Lisbon', 'Portugal')], {
      geocoding,
      weather: { ...weather, getDaily },
    });
    await run(deps, { when: '2027-05' });
    expect(getDaily.mock.calls.map(([q]) => q.area)).toEqual([tenerife, undefined]);
  });

  it('does not hang on a slow source', async () => {
    vi.useFakeTimers();
    const base = createTestDeps();
    const hang = () => new Promise<never>(() => {});
    const { deps } = setup([idea('Lisbon', 'Portugal')], {
      knowledge: { ...base.knowledge, summary: hang },
      weather: { id: 'mock', getDaily: hang, attribution: () => '' },
    });
    const pending = run(deps, { when: '2027-05' });
    await vi.advanceTimersByTimeAsync(9_000);
    expect(names(await pending)).toEqual(['Lisbon']);
  });

  it('reports a model failure instead of an empty list', async () => {
    const stub = stubLlm({
      object: () => {
        throw new LlmError('overloaded', 'busy');
      },
    });
    const deps = createTestDeps({ llm: stub.llm });
    await expect(run(deps)).rejects.toMatchObject({ code: 'overloaded' });
  });

  it('stops looking things up when the client leaves', async () => {
    const controller = new AbortController();
    const demo = createMockGeocoding();
    const geocode = vi.fn(() => {
      controller.abort();
      return Promise.resolve([at('Lisbon', 38.7, -9.1)]);
    });
    const summary = vi.fn(() => Promise.resolve(null));
    const { deps } = setup(
      ['Lisbon', 'Porto', 'Rome', 'Tokyo', 'Paris'].map((n) => idea(n)),
      { geocoding: { ...demo, geocode }, knowledge: { ...createTestDeps().knowledge, summary } },
    );
    await expect(inspire(deps, {}, controller.signal)).rejects.toMatchObject({ code: 'aborted' });
    // only the lookups already running side by side, none of the ones after them
    expect(geocode).toHaveBeenCalledTimes(3);
    expect(summary).not.toHaveBeenCalled();
  });
});

describe('the month of a request', () => {
  it('spans the whole month of a month or a date', () => {
    expect(monthOf('2027-02', '2027-01-01')).toEqual({
      start: '2027-02-01',
      end: '2027-02-28',
      label: 'February 2027',
    });
    expect(monthOf('2027-12-15', '2027-01-01')).toMatchObject({ start: '2027-12-01', end: '2027-12-31' });
  });

  it('reads a month that is over as next year’s', () => {
    expect(monthOf('2026-05', '2027-03-01')).toMatchObject({ start: '2027-05-01' });
    expect(monthOf('1999-01', '2027-03-01')).toMatchObject({ start: '2028-01-01' });
    expect(monthOf('2027-03', '2027-03-20')).toMatchObject({ start: '2027-03-01' });
  });

  it('is unknown for anything else', () => {
    for (const when of [undefined, 'May', '2027-13', '2027']) {
      expect(monthOf(when, '2027-01-01')).toBeUndefined();
    }
  });
});

describe('the size of a request', () => {
  it('does not decide how long the prompt is or how long matching takes', async () => {
    const { deps, objects } = setup([idea('Porto', 'Portugal')]);
    const started = performance.now();
    await run(deps, { exclude: ['('.repeat(1_000_000)], interests: ['x'.repeat(1_000_000)] });
    expect(performance.now() - started).toBeLessThan(2000);
    expect(objects[0]?.prompt?.length).toBeLessThan(5_000);
  });
});
