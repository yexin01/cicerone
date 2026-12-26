/** Which real place a proposed stop is attached to, and what a slow or silent map service costs. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ItineraryOp } from '../../../../shared/ops.ts';
import type { Itinerary, PlaceSummary } from '../../../../shared/schemas.ts';
import { chatRequest, harness, romeTrip, stubPlaces, summary } from '../testkit.ts';

const add = (title: string, extra: object = {}) => ({
  op: 'add_activity',
  dayNumber: 2,
  activity: { title, type: 'culture', durationMinutes: 90, ...extra },
});

function setup(places: ReturnType<typeof stubPlaces>, itinerary: Itinerary = romeTrip()) {
  const h = harness(chatRequest('change my plan', { itinerary }), { places: places.provider });
  const propose = (...ops: object[]) => h.call('propose_changes', { summary: 'x', ops });
  const added = () => {
    const ops: ItineraryOp[] = h.of('proposal').at(-1)?.change.ops ?? [];
    return ops.flatMap((op) => (op.op === 'add_activity' ? [op.activity] : []));
  };
  return { ...h, propose, added };
}

const finding = (...found: PlaceSummary[]) => stubPlaces({ search: () => found });
const kind = (name: string, ...types: string[]) => summary(`mock:${name}`, name, { types });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the place a new stop is attached to', () => {
  it.each([
    ['Lunch at Armando al Pantheon', 'food', 'Pantheon', 'attraction'],
    ['Dinner near the Pantheon', 'food', 'Ristorante Pantheon', 'restaurant'],
    ['Dinner in Trastevere', 'food', 'Trastevere Grill', 'restaurant'],
    ['Tate Modern', 'culture', 'Tate Britain', 'museum'],
    ['Tower Bridge', 'culture', 'Tower of London', 'attraction'],
    ['Casa Batlló', 'culture', 'Casa Milà', 'museum'],
    ['Boat trip on the Tiber', 'leisure', 'Tiber Island', 'attraction'],
  ])('is not one that only shares a word: %s', async (title, type, found, of) => {
    const h = setup(finding(kind(found, of)));
    const result = await h.propose(add(title, { type }));
    expect(result.unverified).toEqual([title]);
    expect(h.added()[0]).not.toHaveProperty('place');
  });

  it('is looked up by name, and may be named after its city', async () => {
    const places = stubPlaces({ search: ({ query }) => [kind(query.split(',')[0] ?? '', 'church')] });
    const h = setup(places, romeTrip({ destination: 'Florence, Italy' }));
    const result = await h.propose(add('Florence Cathedral'));
    expect(result.unverified).toBeUndefined();
    expect(h.added()[0]?.place?.name).toBe('Florence Cathedral');
    // one or two results is how a provider is told that a name is meant, not a kind of place
    expect(places.searches[0]).toMatchObject({ query: 'Florence Cathedral, Florence, Italy', limit: 2 });
  });

  it('is what the title is at, when it says what is done there', async () => {
    const places = finding(kind('Armando al Pantheon', 'restaurant'));
    const h = setup(places);
    await h.propose(add('Lunch at Armando al Pantheon', { type: 'food' }), add('Afternoon at the beach'));
    expect(places.searches[0]?.query).toBe('Armando al Pantheon, Rome');
    expect(places.searches[1]?.query).toBe('Afternoon at the beach, Rome');
    expect(h.added()[0]).toMatchObject({
      title: 'Lunch at Armando al Pantheon',
      place: { name: 'Armando al Pantheon' },
    });
  });

  it('is never one that has closed for good', async () => {
    const places = stubPlaces({
      search: () => [summary('mock:gone', 'Gone Museum')],
      details: () => ({ businessStatus: 'closed_permanently' }),
    });
    const h = setup(places);
    await h.call('lookup_places', { queries: ['Gone Museum'] });
    for (const op of [add('Gone Museum'), add('Gone Museum', { placeHandle: 'pl1' })]) {
      const result = await h.propose(op);
      expect(result.problems).toEqual([expect.stringMatching(/Operation 1.*closed for good/)]);
      expect(result.reason).toBe('Gone Museum has closed for good.');
    }
    expect(h.of('proposal')).toEqual([]);
  });
});

describe('a slow map service', () => {
  it('costs stops their place, not the traveler the proposal', async () => {
    vi.useFakeTimers();
    const slow = <T>(value: T, ms: number) =>
      new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
    const places = stubPlaces({ search: ({ query }) => slow([kind(query.split(',')[0] ?? '')], 7_500) });
    places.provider.getDetails = () => slow(null, 5_500);
    const h = setup(places);

    const answer = h.propose(...Array.from({ length: 12 }, (_, i) => add(`Atelier Number${i}`)));
    await vi.advanceTimersByTimeAsync(45_000);
    const result = await answer;

    expect(result.error).toBeUndefined();
    expect(h.added()).toHaveLength(12);
    const located = h.added().filter((activity) => activity.place).length;
    expect(located).toBeGreaterThanOrEqual(6);
    expect(result.unverified).toHaveLength(12 - located);
  });

  it('leaves the ones it found on the cards of a lookup', async () => {
    vi.useFakeTimers();
    // the only clock that fake timers do not cover
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    const places = stubPlaces({
      search: ({ query, signal }) =>
        query === 'slow'
          ? new Promise((_resolve, reject) =>
              signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }),
            )
          : [summary('mock:quick', 'Quick Bar')],
    });
    const h = setup(places);
    const answer = h.call('lookup_places', { queries: ['slow', 'quick'] });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await answer).toMatchObject({
      results: [{ places: [] }, { places: [{ label: 'Quick Bar' }] }],
      incomplete: expect.any(String) as string,
    });
    expect(h.of('places')[0]?.places).toHaveLength(1);
  });
});

describe('a new title for a stop that is matched to a place', () => {
  const rename = async (from: string, to: string, name = from) => {
    const itinerary = romeTrip();
    const stop = itinerary.days[1]?.activities[1];
    Object.assign(stop ?? {}, { title: from, place: { provider: 'mock', id: 'mock:x', name } });
    const h = setup(stubPlaces(), itinerary);
    return h.propose({ op: 'update_activity', activityId: 'dinner', patch: { title: to } });
  };

  it.each([
    ['Colosseum', 'Colosseo'],
    ['Colosseum', 'コロッセオ (Colosseum)'],
    ['Vatican Museums', 'Vatican Museums and Sistine Chapel'],
    ["St. Peter's Basilica", "Saint Peter's Basilica"],
    ['浅草寺', '浅草寺の朝の散歩'],
    ['วัดพระแก้ว', 'เที่ยววัดพระแก้ว'],
    ['Dinner in Trastevere', 'Late dinner in Trastevere'],
  ])('may change the wording: %s to %s', async (from, to) => {
    expect((await rename(from, to)).proposed).toBe(true);
  });

  it('may name the place the stop is matched to', async () => {
    expect((await rename('Dinner', 'Dinner at Da Enzo', 'Da Enzo al 29')).proposed).toBe(true);
  });

  it.each([
    ['Colosseum', 'Pantheon'],
    ['Colosseum', 'Lunch'],
    ['Tower Bridge', 'Tower of London'],
    ['Trattoria Mario', 'Trattoria Maria'],
    ['Dinner', 'Dinner at Armando'],
    ['浅草寺', '明治神宮'],
    ['Colosseum', 'コロッセオ'],
  ])('may not name another place: %s to %s', async (from, to) => {
    expect(JSON.stringify((await rename(from, to)).problems)).toMatch(
      /keep that place's name.*replace_activity/,
    );
  });
});

describe('a handle', () => {
  it.each([
    ['浅草寺参拝', '浅草寺', 'temples'],
    ['浅草寺参拝', 'Sensō-ji', 'temples'],
    ['Colosseo di notte', 'Colosseum', 'sights'],
  ])('is accepted for a title in another form or script: %s', async (title, label, query) => {
    const h = setup(finding(summary('mock:x', label)));
    await h.call('lookup_places', { queries: [query] });
    const result = await h.propose(add(title, { placeHandle: 'pl1' }));
    expect(result.proposed).toBe(true);
    expect(h.added()[0]?.place?.id).toBe('mock:x');
  });
});

describe('Google names in a script without spaces', () => {
  const google = () =>
    stubPlaces({
      id: 'google',
      search: () => [summary('ChIJ1', '浅草今半 国際通り本店', { provider: 'google' })],
    });
  const propose = async (text: string, said = 'change my plan') => {
    const places = google();
    const h = harness(chatRequest(said, { itinerary: romeTrip() }), { places: places.provider });
    await h.call('lookup_places', { queries: ['すき焼き'] });
    const activity = {
      ...add('すき焼きの夕食').activity,
      type: 'food',
      description: text,
      placeHandle: 'pl1',
    };
    return h.call('propose_changes', { summary: 'x', ops: [{ ...add('x'), activity }] });
  };

  it('are recognized inside a sentence, unless the traveler wrote them', async () => {
    const copied = '夜は浅草今半国際通り本店で夕食を。';
    expect(JSON.stringify((await propose(copied)).problems)).toContain('own words');
    expect((await propose(copied, '浅草今半国際通り本店に行きたいです')).proposed).toBe(true);
    expect((await propose('夜はすき焼きの夕食を。')).proposed).toBe(true);
  });
});
