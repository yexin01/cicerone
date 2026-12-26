import { beforeEach, describe, expect, it, vi } from 'vitest';
import { knownNames, openData, type OpenData } from './openServices.ts';
import {
  byHost,
  down,
  fakeClock,
  hosts,
  never,
  settle,
  testContext,
  type Responder,
  type Sent,
} from './testkit.ts';
import * as fx from './__fixtures__/open.ts';

function setup(respond: Responder, env = {}) {
  const { ctx, sent } = testContext(env, respond);
  return { ctx, sent, data: openData(ctx) };
}

const photon = (data: OpenData, q: string, signal?: AbortSignal, first?: boolean) =>
  data.photonSearch(new URLSearchParams({ q }), signal, first);
const nominatim = (data: OpenData, q: string) => data.nominatimSearch({ q }, 'en');

beforeEach(fakeClock);

describe('open service etiquette', () => {
  it('spaces requests to one service a second apart', async () => {
    const times: number[] = [];
    const { data } = setup(() => {
      times.push(Date.now());
      return fx.photonAnswer(fx.colosseum);
    });
    const start = Date.now();
    await settle(Promise.all(['a', 'b', 'c'].map((q) => photon(data, q))));
    expect(times.map((t) => Math.round((t - start) / 1000))).toEqual([0, 1, 2]);
  });

  it.each([
    ['still does when the public address is written out', 'https://photon.komoot.io/api', 1, 1],
    ["asks the owner's own server for eight at a time", 'http://photon.internal:2322', 8, 20],
  ])('%s', async (_case, photonUrl, atOnce, inOneSecond) => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    const { data, sent } = setup(() => held.then(() => fx.photonAnswer(fx.colosseum)), { photonUrl });
    const searches = Array.from({ length: 20 }, (_, i) => photon(data, `Colosseum ${i}`));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(atOnce);

    answer();
    for (let i = 0; i < 9; i++) {
      await vi.advanceTimersByTimeAsync(100);
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(sent).toHaveLength(inOneSecond);
    expect(await settle(Promise.all(searches))).toHaveLength(20);
  });

  it('lets a person go ahead of the many lookups of the plans', async () => {
    const { data, sent } = setup(() => fx.photonAnswer(fx.colosseum));
    const plans = Array.from({ length: 12 }, (_, i) => photon(data, `Colosseum ${i}`));
    const answered: number[] = [];
    const start = Date.now();
    const person = ['Hotel Artemide', 'Colosseum tickets'].map((q) =>
      photon(data, q, undefined, true).then(() => answered.push(Math.round((Date.now() - start) / 1000))),
    );
    await settle(Promise.all([...plans, ...person]));
    // every second turn is theirs
    expect(answered).toEqual([1, 3]);
    expect(sent.at(-1)?.url.href).not.toContain('Artemide');
  });

  it('goes on with the plans while someone types without a pause', async () => {
    const { data } = setup(() => fx.photonAnswer(fx.colosseum));
    let checked = 0;
    const plans = Array.from({ length: 12 }, (_, i) => photon(data, `Colosseum ${i}`).then(() => checked++));
    const typed = Array.from('abcdefghijklmnopqrst', (letter) => photon(data, letter, undefined, true));
    await vi.advanceTimersByTimeAsync(23_000);
    expect(checked).toBe(12);
    await settle(Promise.all([...typed, ...plans]));
  });

  it('shares queue and cache between providers built from one context', async () => {
    const { ctx, sent, data } = setup(() => fx.photonAnswer(fx.colosseum));
    await settle(photon(data, 'Colosseum'));
    await settle(photon(openData(ctx), 'Colosseum'));
    expect(sent).toHaveLength(1);
  });

  it('keeps an answer for a day', async () => {
    const { data, sent } = setup(() => fx.photonAnswer(fx.colosseum));
    await settle(photon(data, 'Colosseum'));
    vi.advanceTimersByTime(23 * 3_600_000);
    await settle(photon(data, 'Colosseum'));
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(2 * 3_600_000);
    await settle(photon(data, 'Colosseum'));
    expect(sent).toHaveLength(2);
  });

  it('remembers that a request was wrong for ten minutes, not longer', async () => {
    const { data, sent } = setup(() => new Response('bad request', { status: 400 }));
    const search = () => settle(photon(data, 'Colosseum')).catch(() => 'failed');
    await search();
    // reading the remembered refusal must not renew it
    vi.advanceTimersByTime(6 * 60_000);
    await search();
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(5 * 60_000);
    await search();
    expect(sent).toHaveLength(2);
  });

  it.each([
    ['too many requests', 429, 60],
    ['the same in a number of its own', 629, 60],
    ['that it is not for us', 403, 15 * 60],
    ['that it does not take us', 406, 15 * 60],
  ])('leaves a service alone after it said %s', async (_what, status, seconds) => {
    // no `Response` can be made with a number of its own
    const { data, sent } = setup(() =>
      Object.defineProperties(new Response('no'), { status: { value: status }, ok: { value: false } }),
    );
    const fails = async (q: string, requests: number) => {
      await expect(settle(photon(data, q))).rejects.toThrow();
      expect(sent).toHaveLength(requests);
    };
    await fails('one', 1);
    vi.advanceTimersByTime(seconds * 1000 - 1000);
    await fails('two', 1);
    vi.advanceTimersByTime(2000);
    await fails('two', 2);
  });

  it('asks again as soon as an outage may be over, and rests longer while it is not', async () => {
    let broken = true;
    const { data, sent } = setup(() => (broken ? down() : fx.photonAnswer(fx.colosseum)));
    const failsAfter = async (ms: number, requests: number) => {
      vi.advanceTimersByTime(ms);
      await expect(settle(photon(data, 'Colosseum'))).rejects.toThrow();
      expect(sent).toHaveLength(requests);
    };
    await failsAfter(0, 1);
    await failsAfter(4_900, 1);
    await failsAfter(100, 2);
    await failsAfter(9_900, 2);
    await failsAfter(100, 3);

    broken = false;
    vi.advanceTimersByTime(20_000);
    await expect(settle(photon(data, 'Colosseum'))).resolves.toHaveLength(1);
  });

  it('lets one request find out whether a service is back, and does not keep the others', async () => {
    let answer: () => unknown = down;
    const { data, sent } = setup(() => answer());
    await expect(settle(photon(data, 'one'))).rejects.toThrow();
    answer = never;
    vi.advanceTimersByTime(6_000);
    const started = Date.now();
    const others = Promise.allSettled(['two', 'three', 'four'].map((q) => photon(data, q)));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(2);
    expect((await settle(others)).map((result) => result.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
    ]);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('does not let one slow answer hold up the others', async () => {
    const { data } = setup(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      return fx.photonAnswer(fx.colosseum);
    });
    const started = Date.now();
    await settle(Promise.all(['a', 'b', 'c'].map((q) => photon(data, q))));
    expect(Date.now() - started).toBeLessThan(6_000);
  });

  it('does not fail one caller because another one left', async () => {
    const { data } = setup(() => fx.photonAnswer(fx.colosseum));
    const controller = new AbortController();
    const first = photon(data, 'Colosseum', controller.signal);
    const second = photon(data, 'Colosseum');
    controller.abort();
    await expect(settle(first)).rejects.toMatchObject({ code: 'aborted' });
    await expect(settle(second)).resolves.toHaveLength(1);
  });

  it('gives up on a long queue instead of answering too late', async () => {
    const { data, sent } = setup(() => fx.photonAnswer(fx.colosseum));
    const work = Array.from({ length: 45 }, (_, i) => photon(data, `Colosseum ${i}`));
    const results = await settle(Promise.allSettled(work));
    // one under way and forty waiting
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(4);
    expect(sent).toHaveLength(41);
  });

  it('stops when the caller gives up, and does not remember that as a failure', async () => {
    const { data, sent } = setup(() => fx.photonAnswer(fx.colosseum));
    const controller = new AbortController();
    const first = photon(data, 'a');
    const second = photon(data, 'b', controller.signal);
    controller.abort();
    await expect(settle(second)).rejects.toMatchObject({ code: 'aborted' });
    await settle(first);
    expect(sent.map((r) => r.url.searchParams.get('q'))).toEqual(['a']);
    await expect(settle(photon(data, 'b'))).resolves.toHaveLength(1);
    expect(sent).toHaveLength(2);
  });
});

describe('what the services answer', () => {
  it('is read as far as it can be', async () => {
    const { data } = setup(
      byHost({
        'photon.komoot.io': { features: [null, { geometry: {} }, fx.colosseum] },
        'nominatim.openstreetmap.org': [{ osm_type: 'node' }, fx.nominatimPantheon],
      }),
    );
    await expect(settle(photon(data, 'Colosseum'))).resolves.toHaveLength(1);
    await expect(settle(nominatim(data, 'Pantheon'))).resolves.toHaveLength(1);

    const html = setup(() => new Response('<html>rate limited</html>'));
    await expect(settle(photon(html.data, 'Colosseum'))).rejects.toMatchObject({ code: 'upstream_error' });
    const object = setup(() => ({ error: 'nope' }));
    await expect(settle(nominatim(object.data, 'Pantheon'))).rejects.toMatchObject({
      code: 'upstream_error',
    });
  });

  it('holds every name of a place, but not what it was called once', () => {
    const tags = {
      name: 'Nijntjemuseum',
      'name:en': 'Miffy Museum',
      alt_name: 'Nijntje; Museum Miffy',
      name_1: 'Dick Bruna Huis',
      old_name: 'Centraal Museum',
      'name:etymology': 'Nijntje Pluis',
      'addr:housename': 'Villa',
    };
    expect(knownNames(tags)).toEqual([
      'Nijntjemuseum',
      'Miffy Museum',
      'Nijntje',
      'Museum Miffy',
      'Dick Bruna Huis',
    ]);
  });

  it('says where a place is in the words of its country', async () => {
    const parts: Record<string, string>[] = [
      { road: 'Via Roma', city: 'Florence', county: 'Florence', state: 'Tuscany' },
      {
        square: 'Plaça Reial',
        city: 'Barcelona',
        county: 'Barcelonès',
        province: 'Barcelona',
        state: 'Catalonia',
      },
      { hamlet: 'Kamikochi', province: 'Nagano Prefecture' },
    ];
    const { data } = setup(() => parts.map((address) => ({ ...fx.nominatimPantheon, address })));
    const found = await settle(nominatim(data, 'Pantheon'));
    expect(found.map(({ address: a }) => [a.street, a.city, a.county, a.state])).toEqual([
      ['Via Roma', 'Florence', 'Florence', 'Tuscany'],
      ['Plaça Reial', 'Barcelona', 'Barcelona', 'Catalonia'],
      [undefined, 'Kamikochi', undefined, 'Nagano Prefecture'],
    ]);
  });

  it('tells how well known a place is, unless it was asked what is closest', async () => {
    const { data } = setup(({ url }) => {
      const importance = url.searchParams.get('q')?.startsWith('[') ? -0.004 : 0.57;
      return [{ ...fx.nominatimPantheon, importance }];
    });
    const [known] = await settle(nominatim(data, 'Pantheon'));
    expect(known?.importance).toBe(0.57);
    const [close] = await settle(nominatim(data, '[tourism=attraction] 41.9,12.48'));
    expect(close?.importance).toBeUndefined();
  });
});

describe('many places at once', () => {
  const listed = (osmId: string) => ({
    ...fx.nominatimPantheon,
    osm_id: Number(osmId.slice(1)),
    name: `Place ${osmId}`,
    namedetails: {},
  });
  /** Knows every way except number 3. */
  const answers: Responder = ({ url }) =>
    (url.searchParams.get('osm_ids') ?? '')
      .split(',')
      .filter((osmId) => osmId !== 'W3')
      .map(listed);
  const asked = (sent: readonly Sent[]) => sent.map((r) => r.url.searchParams.get('osm_ids'));
  const ways = (...ids: number[]) => ids.map((id) => `way/${id}`);

  it('are read in one request, which the lookups then come from', async () => {
    const { data, sent } = setup(answers);
    await settle(data.nominatimPrefetch(ways(1, 2, 1, 3), 'en'));
    expect(asked(sent)).toEqual(['W1,W2,W3']);

    const found = await settle(Promise.all(ways(1, 2, 3).map((ref) => data.nominatimLookup(ref, 'en'))));
    expect(found.map((place) => place?.name)).toEqual(['Place W1', 'Place W2', undefined]);
    expect(sent).toHaveLength(1);
    // another language has other names
    await settle(data.nominatimLookup('way/1', 'it'));
    expect(sent).toHaveLength(2);
  });

  it('are asked for by the fifty, and not again when they are on file', async () => {
    const { data, sent } = setup(answers);
    await settle(data.nominatimLookup('way/10', 'en'));
    const many = ways(...Array.from({ length: 62 }, (_, i) => i + 10));
    await settle(data.nominatimPrefetch(many, 'en'));
    expect(asked(sent).map((list) => list?.split(',').length)).toEqual([1, 50, 11]);
    await settle(data.nominatimPrefetch(many, 'en'));
    expect(sent).toHaveLength(3);
  });

  it('are all still to be asked for when a server takes fewer', async () => {
    const { data, sent } = setup((request) =>
      request.url.search.includes('%2C') ? new Response('too many ids', { status: 400 }) : answers(request),
    );
    await expect(settle(data.nominatimPrefetch(ways(1, 2), 'en'))).rejects.toMatchObject({
      code: 'upstream_error',
    });
    await expect(settle(data.nominatimLookup('way/2', 'en'))).resolves.toMatchObject({ name: 'Place W2' });
    expect(asked(sent)).toEqual(['W1,W2', 'W2']);
  });

  describe('found by Photon', () => {
    const found = async (data: OpenData) => data.completed(await photon(data, 'Colosseum'), 'en');
    const both = fx.photonAnswer(fx.colosseum, fx.colosseumGiftShop);

    it('get all that Nominatim knows about them', async () => {
      const whole = {
        ...fx.nominatimPantheon,
        osm_type: 'relation',
        osm_id: 1834818,
        importance: 0.58,
        namedetails: { name: 'Colosseo', 'name:en': 'Colosseum' },
      };
      const { data, sent } = setup(
        byHost({ 'photon.komoot.io': both, 'nominatim.openstreetmap.org/lookup': [whole] }),
      );
      const [colosseum, shop] = await settle(found(data));
      expect(colosseum).toMatchObject({ names: ['Colosseum', 'Colosseo'], importance: 0.58 });
      expect(colosseum?.tags.opening_hours).toBeDefined();
      // what Nominatim does not list stays as it was
      expect(shop).toMatchObject({ ref: 'node/333', name: 'Colosseum Gift Shop', tags: {} });
      expect(hosts(sent)).toEqual(['photon.komoot.io', 'nominatim.openstreetmap.org']);
    });

    it('stay as they are while Nominatim is down', async () => {
      const { data } = setup(byHost({ 'photon.komoot.io': both, 'nominatim.openstreetmap.org': down }));
      expect((await settle(found(data))).map((place) => place.name)).toEqual([
        'Colosseum',
        'Colosseum Gift Shop',
      ]);
    });
  });
});
