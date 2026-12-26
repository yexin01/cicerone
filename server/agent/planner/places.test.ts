/**
 * The pipeline against the ways a real places service behaves: Google without names (reference
 * mode), outages, a full request queue and slow answers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ItinerarySchema, type LatLng, type PlaceSummary } from '../../../shared/schemas.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { AppError } from '../../lib/errors.ts';
import { nominatimPantheon } from '../../providers/places/__fixtures__/open.ts';
import { askMap, type Spot } from '../../providers/places/__fixtures__/openMap.ts';
import { createOsmPlaces } from '../../providers/places/osm.ts';
import { fakeClock, settle, testContext } from '../../providers/places/testkit.ts';
import type { KnowledgeProvider, LlmProvider, PlacesProvider, WikiSummary } from '../../types.ts';
import { generateTrip } from './generate.ts';
import { CAPS, LIMITS } from './limits.ts';
import type { DraftStop } from './llmSchemas.ts';
import { verifyTrip } from './recheck.ts';
import { createResolver, pickPlace, type PlaceQuery } from './resolve.ts';
import {
  drafts,
  failingPlaces,
  fakePlaces,
  live,
  near,
  plan,
  planRequest,
  romePlaces,
  scriptedModel,
  spyModel,
  stop,
  stopNamed,
  stopsOf,
  testDeps,
  titlesOf,
} from './testkit.ts';

const slug = (text: string) => text.toLowerCase().replace(/\W+/g, '-');

/**
 * Google under EEA terms: ids and positions only. `name` echoes the query, so a result is only as
 * good as what was asked.
 */
function referencePlaces() {
  const searches: string[] = [];
  const places: PlacesProvider = {
    ...fakePlaces([]),
    id: 'google',
    content: 'reference',
    searchText: ({ query }) => {
      searches.push(query);
      const found: PlaceSummary = {
        provider: 'google',
        id: `ref-${slug(query)}`,
        name: query,
        location: near(searches.length / 2000),
      };
      return Promise.resolve([found]);
    },
    getDetails: (id, opts) =>
      Promise.resolve({ provider: 'google', id, name: opts?.nameHint ?? '', location: near(0) }),
  };
  return { places, searches };
}

describe('planning with a provider that returns no names', () => {
  const days = [
    [
      stop('Pantheon', { placeQuery: 'things to do near the Pantheon, Rome' }),
      stop('Trevi Fountain'),
      stop('Lunch in Trastevere', { type: 'food' }),
      stop('Stroll through Monti'),
    ],
  ];

  async function run() {
    const reference = referencePlaces();
    const spy = spyModel(scriptedModel(drafts(days)));
    const searchedBeforeDrafting: number[] = [];
    const llm: LlmProvider = {
      ...spy.llm,
      generateObject: (req) => {
        searchedBeforeDrafting.push(reference.searches.length);
        return spy.llm.generateObject(req);
      },
    };
    const result = await plan({}, { deps: testDeps({ llm, places: reference.places }) });
    return { ...result, ...reference, prompts: spy.prompts, searchedBeforeDrafting };
  }

  it('asks the places service nothing before the model has named the stops', async () => {
    const { searchedBeforeDrafting, prompts, searches } = await run();
    expect(searchedBeforeDrafting[0]).toBe(0);
    for (const query of searches) expect(prompts[0]).not.toContain(query);
  });

  it('confirms each stop with a search for its own name and city, keeping the model’s words', async () => {
    const { itinerary, searches } = await run();
    expect(searches.sort()).toEqual(['Pantheon, Rome', 'Trevi Fountain, Rome']);
    for (const activity of stopsOf(itinerary).filter((a) => a.place)) {
      expect(activity.place).toEqual({
        provider: 'google',
        id: `ref-${slug(`${activity.title}, Rome`)}`,
        name: activity.title,
      });
      expect(activity.coordinates).toBeDefined();
      expect(activity.location).not.toContain('things to do');
    }
    expect(JSON.stringify(itinerary)).not.toContain('things to do');
  });

  it('never calls a match verified when there was no name to compare', async () => {
    const { itinerary, warnings, searches } = await run();
    const matched = stopsOf(itinerary).filter((a) => a.place);
    expect(matched.length).toBeGreaterThan(0);
    for (const activity of matched) {
      expect(activity.verification).toBe('ambiguous');
      // one notice for the trip, not a warning on every stop
      expect((activity.warnings ?? []).map((w) => w.code)).not.toContain('unverified_place');
    }
    expect(warnings?.filter((w) => w.message.includes('names cannot be compared'))).toHaveLength(1);
    // and no repair pass goes hunting for better matches
    expect(searches).toHaveLength(2);
  });

  it('forgets that a place could not be checked once it has been', async () => {
    const llm = scriptedModel(drafts([[stop('Pantheon')]]));
    const { itinerary } = await plan({}, { deps: testDeps({ llm, places: failingPlaces() }) });
    expect(stopNamed(itinerary, 'Pantheon').warnings?.[0]?.message).toContain('could not be checked');
    const { checks } = await verifyTrip(
      testDeps({ places: referencePlaces().places, llm: null }),
      { itinerary },
      new AbortController().signal,
    );
    expect(checks[0]?.verification).toBe('ambiguous');
    expect(checks[0]?.warnings.map((w) => w.code)).not.toContain('unverified_place');
  });

  it('keeps a match unconfirmed when the trip is checked again', async () => {
    const reference = referencePlaces();
    const llm = scriptedModel(drafts(days));
    const { itinerary } = await plan({}, { deps: testDeps({ llm, places: reference.places }) });
    const checked = await verifyTrip(
      testDeps({ places: reference.places, llm: null }),
      { itinerary },
      new AbortController().signal,
    );
    const named = new Set(
      stopsOf(itinerary)
        .filter((a) => a.place)
        .map((a) => a.id),
    );
    for (const check of checked.checks.filter((c) => named.has(c.activityId))) {
      expect(check.verification).toBe('ambiguous');
    }
    expect(checked.tripWarnings.map((w) => w.message).join(' ')).toContain('names cannot be compared');
  });

  it('never attaches whatever comes back to a name that is no particular place', async () => {
    const { itinerary, changeSummary } = await run();
    expect(stopsOf(itinerary).map((a) => a.title)).not.toContain('Lunch in Trastevere');
    expect(changeSummary).toContain('not a specific place');
    const stroll = stopNamed(itinerary, 'Stroll through Monti');
    expect(stroll.place).toBeUndefined();
    expect(stroll.verification).toBe('unverified');
  });

  it('takes candidate material from the encyclopaedia and the guide instead', async () => {
    const spy = spyModel(scriptedModel(drafts(days)));
    const page = (title: string, dLat: number): WikiSummary => ({
      title,
      extract: '',
      url: 'https://en.wikipedia.org/wiki/x',
      lang: 'en',
      location: near(dLat),
    });
    const base = testDeps();
    const deps = testDeps({
      llm: spy.llm,
      places: referencePlaces().places,
      knowledge: {
        ...base.knowledge,
        search: () => Promise.resolve([page('Keats-Shelley House', 0.001), page('Far Away Castle', 20)]),
      },
    });
    await plan({}, { deps });
    expect(spy.prompts[0]).toContain('Keats-Shelley House');
    expect(spy.prompts[0]).not.toContain('Far Away Castle');
  });
});

/** Every call fails in the given way. */
function brokenPlaces(fail: () => Promise<never>): PlacesProvider {
  return { ...fakePlaces([]), searchText: fail, getDetails: fail };
}

const FAILURES: [string, () => Promise<never>][] = [
  [
    'throws',
    () => {
      throw new Error('boom');
    },
  ],
  [
    'rejects because its queue is full',
    () => Promise.reject(new AppError('rate_limited', 'A free map data service is busy.')),
  ],
  ['never answers', () => new Promise<never>(() => undefined)],
];

describe.each(FAILURES)('planning when the places service %s', (_name, fail) => {
  it('still returns a valid plan, with every stop flagged and a warning for the trip', async () => {
    const llm = scriptedModel(drafts([[stop('Pantheon'), stop('Colosseum')], [stop('Trevi Fountain')]]));
    const { itinerary, warnings, events } = await plan(
      { durationDays: 2, mustVisit: 'Spanish Steps' },
      {
        deps: testDeps({ llm, places: brokenPlaces(fail) }),
        limits: { lookupMs: 30, detailsMs: 30, verifyStageMs: 200 },
      },
    );
    expect(ItinerarySchema.safeParse(itinerary).success).toBe(true);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(stopsOf(itinerary).map((a) => a.title)).toEqual(
      expect.arrayContaining(['Pantheon', 'Colosseum', 'Trevi Fountain', 'Spanish Steps']),
    );
    for (const activity of stopsOf(itinerary)) {
      expect(activity.verification).toBe('unverified');
      expect(activity.place).toBeUndefined();
      expect(activity.warnings?.map((w) => w.code)).toContain('unverified_place');
    }
    expect(warnings?.map((w) => w.message).join(' ')).toContain('places service did not answer');
    expect(itinerary.verifiedAt).toBeUndefined();
  });
});

describe('the time budget of the lookups', () => {
  const two = () => drafts([[stop('Pantheon'), stop('Colosseum')]]);

  it('is not used up by a slow model', async () => {
    const inner = scriptedModel(two());
    const llm: LlmProvider = {
      ...inner,
      generateObject: async (req) => {
        await new Promise((resolve) => setTimeout(resolve, 120));
        return inner.generateObject(req);
      },
    };
    const { itinerary } = await plan(
      { mustVisit: 'Trevi Fountain' },
      { deps: testDeps({ llm, places: fakePlaces(romePlaces()) }), limits: { verifyStageMs: 80 } },
    );
    expect(stopsOf(itinerary).map((a) => a.verification)).toEqual(['verified', 'verified', 'verified']);
  });

  it('for opening hours does not stop places from being confirmed', async () => {
    const places = fakePlaces(romePlaces(), { provider: 'google', content: 'reference' });
    const llm = scriptedModel(drafts([['Pantheon', 'Colosseum', 'Piazza Navona'].map((n) => stop(n))]));
    const slow: PlacesProvider = { ...places, getDetails: () => new Promise(() => undefined) };
    const { itinerary } = await plan(
      {},
      { deps: testDeps({ llm, places: slow }), limits: { detailsMs: 20, verifyStageMs: 30 } },
    );
    expect(stopsOf(itinerary).every((a) => a.place && a.coordinates)).toBe(true);
  });

  it('is reported as it goes', async () => {
    const names = romePlaces()
      .slice(0, 6)
      .map((p) => p.name);
    const llm = scriptedModel(drafts([names.map((n) => stop(n))]));
    const { events } = await plan({}, { deps: testDeps({ llm, places: fakePlaces(romePlaces()) }) });
    const messages = events.flatMap((e) => (e.type === 'progress' ? [e.message] : []));
    expect(messages).toContain('Checked 2 of 6 places');
    expect(messages).toContain('Confirmed 6 of 6 stops');
  });
});

describe('looking places up while the days are written', () => {
  const pause = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new Error('aborted'));
      });
    });

  /** Rome on a slow map service, which counts what it is asked, and how much at once. */
  function slowRome() {
    const inner = fakePlaces(romePlaces());
    const seen = { asked: [] as string[], running: 0, most: 0 };
    const places: PlacesProvider = {
      ...inner,
      searchText: async (q) => {
        seen.asked.push(q.query);
        seen.most = Math.max(seen.most, ++seen.running);
        try {
          await pause(10, q.signal);
          return await inner.searchText(q);
        } finally {
          seen.running--;
        }
      },
    };
    return { places, seen };
  }

  const names = romePlaces().map((p) => p.name);
  /** Two days; `second` runs before the model answers for the second one. */
  const twoDays = (second: (signal?: AbortSignal) => Promise<void>): LlmProvider => {
    const inner = scriptedModel(
      drafts([names.slice(0, 6).map((n) => stop(n)), names.slice(6).map((n) => stop(n))]),
    );
    let days = 0;
    return {
      ...inner,
      generateObject: async (req) => {
        if (req.purpose === 'planner.day' && ++days === 2) await second(req.signal);
        return inner.generateObject(req);
      },
    };
  };

  it('starts with a day as soon as it is drafted, a few places at a time and each one once', async () => {
    const { places, seen } = slowRome();
    let early = 0;
    const llm = twoDays(async () => {
      await pause(60);
      early = seen.asked.length;
    });
    const { itinerary } = await plan({ durationDays: 2 }, { deps: testDeps({ llm, places }) });
    expect(early).toBeGreaterThan(CAPS.lookupConcurrency);
    expect(seen.most).toBe(CAPS.lookupConcurrency);
    expect(seen.asked).toHaveLength(names.length);
    expect(new Set(seen.asked).size).toBe(names.length);
    expect(stopsOf(itinerary).every((a) => a.verification === 'verified')).toBe(true);
  });

  it.each(['the traveler leaves', 'the run fails'])('stops when %s', async (why) => {
    const { places, seen } = slowRome();
    const controller = new AbortController();
    const llm = twoDays(async (signal) => {
      await pause(5);
      if (why === 'the traveler leaves') controller.abort();
      await pause(1_000, signal);
    });
    const run = generateTrip(
      testDeps({ llm, places }),
      planRequest({ durationDays: 2 }),
      (event) => {
        const message = event.type === 'progress' ? event.message : '';
        if (why === 'the run fails' && message.startsWith('Drafted')) throw new Error('nobody can hear it');
      },
      controller.signal,
    );
    await expect(run).rejects.toThrow();
    const asked = seen.asked.length;
    expect(asked).toBeGreaterThan(0);
    await pause(60);
    expect(seen.asked).toHaveLength(asked);
    expect(seen.running).toBe(0);
  });
});

describe('several trips planned at once on one server', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** How many stops of each trip are confirmed when the services take one request a second. */
  const confirmed = async (trips: number, stops: number) => {
    fakeClock();
    let id = 0;
    const { ctx } = testContext({}, ({ url }) => {
      const name = url.searchParams.get('q')?.split(',')[0] ?? '';
      return [{ ...nominatimPantheon, osm_id: ++id, name, namedetails: { name } }];
    });
    const deps = testDeps({ places: createOsmPlaces(ctx) });
    const area = { center: near(0), radiusMeters: 75_000 };
    const letters = (n: number) => String.fromCharCode(97 + (n % 26), 97 + Math.floor(n / 26));
    const checkTrip = async (trip: number) => {
      const resolver = createResolver(deps, { limits: LIMITS, signal: live() });
      const names = Array.from({ length: stops }, (_, i) => `Museo ${letters(i)}ra ${letters(trip)}lto`);
      const found = await mapLimit(names, CAPS.lookupConcurrency, (name) =>
        resolver.resolve({ name, query: `${name}, Rome`, area }),
      );
      return found.filter((r) => r.status === 'matched').length;
    };
    return settle(Promise.all(Array.from({ length: trips }, (_, trip) => checkTrip(trip))));
  };

  it('take turns with the free services, and each gets its places confirmed', async () => {
    expect(await confirmed(4, 8)).toEqual([8, 8, 8, 8]);
  });

  it('are three weeks in full', async () => {
    expect(await confirmed(3, 30)).toEqual([30, 30, 30]);
  });

  it('share what there is when they are too many, and none is left with nothing', async () => {
    for (const stops of await confirmed(8, 30)) expect(stops).toBeGreaterThan(6);
  });
});

describe('a stop looked up on the open map', () => {
  beforeEach(fakeClock);
  afterEach(() => {
    vi.useRealTimers();
  });

  const inRome = { city: 'Rome', country: 'Italy' };
  const onTheMap = async (map: Spot[], stops: DraftStop[], input?: Record<string, unknown>) => {
    const { ctx, sent } = testContext({}, ({ url }) => askMap(map, url));
    const deps = testDeps({ llm: scriptedModel(drafts([stops])), places: createOsmPlaces(ctx) });
    const { itinerary } = await settle(plan(input, { deps }));
    return { itinerary, sent };
  };

  it('is found by what signs there call it, and is the one that was meant', async () => {
    const baths: Spot = {
      ref: 'way/7',
      at: near(0.004),
      tags: { tourism: 'museum', name: 'Terme di Diocleziano' },
      address: inRome,
    };
    const named = stop('Baths of the Emperor', { localName: 'Terme di Diocleziano' });
    const { itinerary, sent } = await onTheMap([baths], [named]);
    expect(stopNamed(itinerary, 'Baths of the Emperor')).toMatchObject({
      verification: 'verified',
      place: { id: 'osm:way/7', name: 'Terme di Diocleziano' },
    });
    expect(sent.map(({ url }) => url.searchParams.get('q'))).toEqual(['Terme di Diocleziano']);
  });

  it('is the one at the pin when an import says where it is', async () => {
    const church = (id: number, at: LatLng, importance: number): Spot => ({
      ref: `way/${id}`,
      at,
      tags: { amenity: 'place_of_worship', name: 'San Lorenzo' },
      address: inRome,
      importance,
    });
    const pin = near(0.01);
    const map = [church(1, near(0), 0.5), church(2, near(0.0101), 0)];
    const saved = { name: 'San Lorenzo', location: pin };
    const wishlist = [{ id: 'w', type: 'url', content: '', places: [saved] }];
    const { itinerary } = await onTheMap(map, [stop('San Lorenzo')], { wishlist });
    expect(stopNamed(itinerary, 'San Lorenzo').place?.id).toBe('osm:way/2');
    const { itinerary: other } = await onTheMap(map, [stop('San Lorenzo')]);
    expect(stopNamed(other, 'San Lorenzo').place?.id).toBe('osm:way/1');
  });
});

describe('a saved trip on the open map', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const saved = async (ids: string[]) => {
    const { itinerary } = await plan({}, { deps: testDeps({ places: fakePlaces(romePlaces()) }) });
    const [day] = itinerary.days;
    const [like] = day?.activities ?? [];
    if (!day || !like) throw new Error('the plan has no stops');
    const activities = ids.map((id, i) => ({
      ...like,
      id: `stop-${i}`,
      title: `Museum ${i}`,
      place: { provider: 'osm' as const, id, name: `Museum ${i}` },
      coordinates: near(0),
    }));
    return { ...itinerary, days: [{ ...day, activities }] };
  };

  it.each([
    ['in one request', true, 1],
    ['one by one when the server takes fewer', false, 7],
  ])('is checked %s', async (_how, together, requests) => {
    const itinerary = await saved([1, 2, 3, 4, 5, 6].map((n) => `osm:way/${n}`));
    fakeClock();
    const { ctx, sent } = testContext({}, ({ url }) => {
      const ids = (url.searchParams.get('osm_ids') ?? '').split(',');
      if (ids.length > 1 && !together) return new Response('too many ids', { status: 400 });
      return ids.map((id) => ({ ...nominatimPantheon, osm_id: Number(id.slice(1)) }));
    });
    const deps = testDeps({ places: createOsmPlaces(ctx) });
    const { checks, verifiedAt } = await settle(verifyTrip(deps, { itinerary }, live()));
    expect(checks.map((c) => c.verification)).toEqual(Array(6).fill('verified'));
    expect(verifiedAt).toBeDefined();
    expect(sent).toHaveLength(requests);
  });
});

describe('what a provider returns is not taken on trust', () => {
  const pick = (name: string, type: PlaceQuery['type'], found: { name: string; types: string[] }) => {
    const place = { provider: 'osm' as const, id: 'x', location: near(0.001), ...found };
    const area = { center: near(0), radiusMeters: 10_000 };
    const picked = pickPlace([place], { name, query: name, type, area }, 'full');
    return picked !== null;
  };

  it('tells a place to eat or drink from a sight by whole words of its type', () => {
    expect(
      pick('Szechenyi Baths', 'leisure', { name: 'Szechenyi Thermal Baths', types: ['public_bath'] }),
    ).toBe(true);
    expect(
      pick('Grand Hotel', 'food', { name: 'Grand Hotel Barber', types: ['barber', 'shop=barber'] }),
    ).toBe(false);
    const cafe = { name: 'Armando al Pantheon', types: ['restaurant', 'food', 'amenity=restaurant'] };
    expect(pick('Pantheon', 'culture', cafe)).toBe(false);
    expect(pick('Armando Pantheon', 'food', cafe)).toBe(true);
    // the key of a map tag is not what the place is
    expect(pick('Pantheon', 'culture', { name: 'Forno al Pantheon', types: ['bakery', 'shop=bakery'] })).toBe(
      false,
    );
  });

  it('lets a shop sell food', () => {
    const eataly = { name: 'Eataly Roma Ostiense', types: ['food_store', 'store', 'food'] };
    expect(pick('Eataly', 'shopping', eataly)).toBe(true);
    expect(pick('Eataly', 'culture', eataly)).toBe(false);
  });

  it('ignores a position that cannot exist', async () => {
    const places = fakePlaces([
      { name: 'Pantheon', location: near(0) },
      { name: 'Colosseum', location: { lat: Number.NaN, lng: 500 } },
    ]);
    const llm = scriptedModel(drafts([[stop('Pantheon'), stop('Colosseum')]]));
    const { itinerary } = await plan({}, { deps: testDeps({ llm, places }) });
    expect(ItinerarySchema.safeParse(itinerary).success).toBe(true);
    expect(stopNamed(itinerary, 'Colosseum').coordinates).toBeUndefined();
  });

  it('leaves out a stop far from all the others when nothing says where the city is', async () => {
    const places = fakePlaces([...romePlaces(), { name: 'Louvre', location: { lat: 48.86, lng: 2.34 } }]);
    const llm = scriptedModel(
      drafts([['Pantheon', 'Louvre', 'Colosseum', 'Piazza Navona'].map((n) => stop(n))]),
    );
    const base = testDeps();
    const geocoding = { ...base.geocoding, geocode: () => Promise.reject(new Error('down')) };
    const { itinerary, changeSummary } = await plan({}, { deps: testDeps({ llm, places, geocoding }) });
    expect(stopsOf(itinerary).map((a) => a.title)).not.toContain('Louvre');
    expect(stopsOf(itinerary)).toHaveLength(3);
    expect(changeSummary).toContain('Left out Louvre (not in Rome).');
  });
});

describe('a destination that is not on the map', () => {
  const nowhere = { ...testDeps().geocoding, geocode: () => Promise.resolve([]) };
  const planned = (places: PlacesProvider) => {
    const llm = scriptedModel(drafts([[stop('Old Harbor Museum'), stop('Hill Fort')]]));
    const deps = testDeps({ llm, places, geocoding: nowhere });
    return plan({ destination: 'Qwertyville' }, { deps });
  };

  it('is named as the reason why nothing in the plan could be checked', async () => {
    const { itinerary, changeSummary } = await planned(fakePlaces([]));
    expect(itinerary.center).toBeUndefined();
    expect(changeSummary).toBe(
      'Planned 2 stops over 1 day. We could not find Qwertyville on the map. Check how it is spelled.',
    );
  });

  it('is not said to be misspelled when the map did not answer', async () => {
    const { changeSummary } = await planned(failingPlaces());
    expect(changeSummary).toBe('Planned 2 stops over 1 day.');
  });

  it('is no reason for anything when its places were found', async () => {
    const found = ['Old Harbor Museum', 'Hill Fort'].map((name, i) => ({ name, location: near(i / 100, 0) }));
    const { itinerary, changeSummary } = await planned(fakePlaces(found));
    expect(itinerary.center).toBeDefined();
    expect(changeSummary).toBe('Planned 2 stops over 1 day.');
  });
});

describe('research from the encyclopaedia and the guide', () => {
  async function research(sections: Record<string, string>, destination = 'Rome') {
    const spy = spyModel(scriptedModel(drafts([[stop('Pantheon')]])));
    const asked = { search: [] as string[], summary: [] as string[] };
    const knowledge: KnowledgeProvider = {
      search: ({ query }) => {
        asked.search.push(query);
        return Promise.resolve([]);
      },
      summary: (title) => {
        asked.summary.push(title);
        return Promise.resolve(null);
      },
      travelGuide: () =>
        Promise.resolve({ title: 'Rome', url: 'https://en.wikivoyage.org/wiki/Rome', sections }),
    };
    const deps = testDeps({ llm: spy.llm, places: fakePlaces(romePlaces()), knowledge });
    await plan({ destination }, { deps });
    return { prompt: spy.prompts[0] ?? '', ...asked };
  }

  it('reaches the model under readable headings, for each section that helps plan a day', async () => {
    const { prompt } = await research({
      get_around: 'Take tram eight.',
      stay_safe: 'Mind bus 64.',
      see: 'The domes.',
      eat: 'Supplì.',
      sleep: 'Near Termini.',
    });
    for (const [heading, text] of [
      ['Get around', 'Take tram eight.'],
      ['Stay safe', 'Mind bus 64.'],
      ['See', 'The domes.'],
      ['Eat', 'Supplì.'],
    ]) {
      expect(prompt).toContain(`"${heading}":"${text}"`);
    }
    expect(prompt).not.toContain('Near Termini.');
  });

  it('also reads the older spelling of the section names', async () => {
    const { prompt } = await research({ 'Get around': 'Take tram eight.' });
    expect(prompt).toContain('"Get around":"Take tram eight."');
  });

  it('asks for what is around the centre, and for pages by the plain place name', async () => {
    const { search, summary } = await research({}, 'Rome, Italy');
    expect(search).toEqual(['sights']);
    expect(summary).toEqual(['Rome']);
  });
});

describe('a hotel that was only typed in', () => {
  const stayingAt = (name: string, address = '') => ({
    arrival: { type: 'flight' as const, location: '', time: '' },
    departure: { type: 'flight' as const, location: '', time: '' },
    accommodation: { name, address },
  });
  /** The shortest walk between them, but not the shortest way there from a hotel by the Colosseum. */
  const DRAFTED = ['Spanish Steps', 'Pantheon', 'Trevi Fountain', 'Colosseum'];
  const hotels = [
    { name: 'Hotel Aurora', location: near(-0.0085, 0.0165), types: ['lodging'], address: 'Via Labicana 9' },
  ];
  const planned = async (name: string, options: Parameters<typeof fakePlaces>[1] = {}) => {
    const llm = scriptedModel(drafts([DRAFTED.map((title) => stop(title))]));
    const places = fakePlaces([...romePlaces(), ...hotels], options);
    return (await plan({ logistics: stayingAt(name) }, { deps: testDeps({ llm, places }) })).itinerary;
  };

  it('is found on the map, and the day leads from there and back', async () => {
    const itinerary = await planned('Hotel Aurora');
    expect(itinerary.logistics.accommodation).toEqual({
      name: 'Hotel Aurora',
      address: '',
      coordinates: hotels[0]?.location,
      place: { provider: 'mock', id: 'id-hotel-aurora', name: 'Hotel Aurora', address: 'Via Labicana 9' },
    });
    expect(titlesOf(itinerary)).toEqual([['Pantheon', 'Spanish Steps', 'Trevi Fountain', 'Colosseum']]);
  });

  it('keeps no more of a Google hotel than its id', async () => {
    const { accommodation } = (await planned('hotel aurora', { provider: 'google' })).logistics;
    expect(accommodation).toEqual({
      name: 'hotel aurora',
      address: '',
      coordinates: hotels[0]?.location,
      place: { provider: 'google', id: 'id-hotel-aurora', name: 'hotel aurora' },
    });
  });

  it.each(['Hotel Boreale', 'our Airbnb', ''])(
    'stays as it was typed when nobody knows it: "%s"',
    async (name) => {
      const itinerary = await planned(name);
      expect(itinerary.logistics.accommodation).toEqual({ name, address: '' });
      expect(titlesOf(itinerary)).toEqual([DRAFTED]);
    },
  );
});

describe('a hotel picked from Google', () => {
  const stay = {
    name: 'Hotel Aurora',
    address: '',
    coordinates: near(0.5),
    place: { provider: 'google' as const, id: 'hotel-1' },
  };
  const logistics = {
    arrival: { type: 'flight' as const, location: '', time: '' },
    departure: { type: 'flight' as const, location: '', time: '' },
    accommodation: stay,
  };

  it('has its position read again in the run that dates it, or left out', async () => {
    const llm = scriptedModel(drafts([[stop('Pantheon')]]));
    const places = fakePlaces(romePlaces(), { provider: 'google' });
    const planned = async (getDetails: PlacesProvider['getDetails']) =>
      (await plan({ logistics }, { deps: testDeps({ llm, places: { ...places, getDetails } }) })).itinerary;

    const fresh = await planned((id, opts) =>
      id === 'hotel-1'
        ? Promise.resolve({ provider: 'google', id, name: '', location: near(0.001) })
        : places.getDetails(id, opts),
    );
    expect(fresh.logistics.accommodation.coordinates).toEqual(near(0.001));
    expect(fresh.verifiedAt).toBeDefined();

    const unread = await planned((id, opts) =>
      id === 'hotel-1' ? Promise.reject(new Error('down')) : places.getDetails(id, opts),
    );
    expect(unread.logistics.accommodation.coordinates).toBeUndefined();
    expect(unread.logistics.accommodation.place?.id).toBe('hotel-1');
  });
});
