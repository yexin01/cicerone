import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createOsmPlaces } from './osm.ts';
import { lookupOsmHours } from './osmHours.ts';
import { fakeClock, never, settle, testContext, type Responder, type Sent } from './testkit.ts';
import * as fx from './__fixtures__/open.ts';

const rome = { lat: 41.9, lng: 12.49 };

function setup(respond: Responder, env = {}) {
  const { ctx, sent } = testContext(env, respond);
  return { ctx, sent, places: createOsmPlaces(ctx) };
}

/** A fresh failing response for every request: a body can only be used once. */
const down = () => new Response('down', { status: 500 });

/** Answers by host; anything not listed is unexpected. */
const byHost =
  (answers: Record<string, unknown>): Responder =>
  ({ url }) => {
    const key = Object.keys(answers).find((k) => `${url.host}${url.pathname}`.startsWith(k));
    const answer = key === undefined ? undefined : answers[key];
    return typeof answer === 'function' ? (answer as () => Response)() : answer;
  };

const hosts = (sent: Sent[]) => sent.map((r) => r.url.host);
const params = (request: Sent | undefined) => [...(request?.url.searchParams ?? [])];
const overpassQuery = (request: Sent | undefined) => new URLSearchParams(request?.body).get('data');

beforeEach(fakeClock);

describe('searchText', () => {
  it('asks Photon with a position bias, box and tag filter', async () => {
    const { places, sent } = setup(byHost({ 'photon.komoot.io/api': fx.photonAnswer(fx.colosseum) }));
    const found = await settle(
      places.searchText({
        query: 'Colosseum, Rome',
        near: rome,
        radiusMeters: 2000,
        type: 'attraction',
        languageCode: 'de-DE',
        limit: 5,
      }),
    );

    expect(sent).toHaveLength(1);
    expect(sent[0]?.method).toBe('GET');
    expect(sent[0]?.headers['user-agent']).toBe('Cicerone-test');
    expect(sent[0]?.url.origin + (sent[0]?.url.pathname ?? '')).toBe('https://photon.komoot.io/api');
    expect(params(sent[0])).toEqual([
      ['q', 'Colosseum, Rome'],
      ['limit', '13'],
      ['lang', 'de'],
      ['lat', '41.9'],
      ['lon', '12.49'],
      ['bbox', '12.465862,41.882034,12.514138,41.917966'],
      ['osm_tag', 'tourism:attraction'],
      ['osm_tag', 'tourism:museum'],
      ['osm_tag', 'historic:monument'],
      ['osm_tag', 'historic:castle'],
      ['osm_tag', 'historic:ruins'],
      ['osm_tag', 'historic:archaeological_site'],
    ]);
    expect(found).toEqual([
      {
        provider: 'osm',
        id: 'osm:relation/1834818',
        name: 'Colosseum',
        address: 'Piazza del Colosseo 1, 00184 Rome, Italy',
        location: { lat: 41.8902, lng: 12.4922 },
        types: ['attraction', 'tourism=attraction'],
        primaryType: 'attraction',
        primaryTypeLabel: 'Attraction',
      },
    ]);
  });

  it('leaves the language out when Photon cannot speak it, and uses a custom server', async () => {
    const { places, sent } = setup(byHost({ 'photon.example/api': fx.photonAnswer(fx.colosseum) }), {
      photonUrl: 'https://photon.example/api/',
    });
    await settle(places.searchText({ query: 'Colosseo', languageCode: 'it' }));
    expect(sent[0]?.url.href).toBe('https://photon.example/api?q=Colosseo&limit=18');
  });

  it('verifies a single name: not the namesake elsewhere, not the gift shop', async () => {
    const { places } = setup(
      byHost({
        'photon.komoot.io/api': fx.photonAnswer(fx.colosseumElsewhere, fx.colosseumGiftShop, fx.colosseum),
      }),
    );
    const found = await settle(places.searchText({ query: 'Colosseum, Rome', limit: 1 }));
    expect(found.map((p) => p.id)).toEqual(['osm:relation/1834818']);
  });

  describe('looks a name up among all that is called after it', () => {
    const florence = { lat: 43.7698, lng: 11.2556 };
    const at = (
      id: number,
      name: string,
      tag: string,
      { city = 'Florence', lat = 43.773, lng = 11.25 } = {},
    ) => {
      const [osm_key, osm_value] = tag.split('=');
      const where = { city, state: 'Tuscany', country: 'Italy', countrycode: 'IT' };
      return fx.photonFeature(lng, lat, { osm_type: 'N', osm_id: id, osm_key, osm_value, name, ...where });
    };
    const inPrato = { city: 'Prato', lat: 43.882, lng: 11.0977 };

    it.each<[string, ReturnType<typeof at>[], number[]]>([
      [
        'Santa Maria Novella, Florence',
        [
          at(1, 'Santa Maria Novella', 'highway=bus_stop'),
          at(2, 'Santa Maria Novella', 'amenity=parking'),
          at(3, 'Firenze Santa Maria Novella', 'railway=station'),
          at(4, 'Hotel Santa Maria Novella', 'tourism=hotel'),
          at(5, 'Santa Maria Novella', 'shop=perfumery'),
          at(6, 'Basilica of Santa Maria Novella', 'building=church'),
        ],
        [6],
      ],
      [
        'Santa Maria Novella Station, Florence',
        [
          at(1, 'Santa Maria Novella', 'building=church'),
          at(2, 'Firenze Santa Maria Novella', 'railway=station'),
        ],
        [2],
      ],
      ['Duomo, Florence', [at(1, 'Duomo di Prato', 'building=cathedral', inPrato)], []],
      [
        'Duomo, Florence',
        [
          at(1, 'Duomo di Prato', 'building=cathedral', inPrato),
          at(2, 'Duomo di Firenze', 'building=cathedral'),
        ],
        [2],
      ],
      [
        'San Lorenzo, Florence',
        [
          at(1, 'San Lorenzo', 'amenity=place_of_worship', inPrato),
          at(2, 'San Lorenzo', 'amenity=restaurant'),
          at(3, 'Basilica di San Lorenzo', 'amenity=place_of_worship'),
        ],
        [3],
      ],
      [
        'Trattoria San Lorenzo, Florence',
        [
          at(1, 'San Lorenzo', 'amenity=restaurant'),
          at(2, 'Basilica di San Lorenzo', 'amenity=place_of_worship'),
        ],
        [1],
      ],
      // the name of a shop or a street that only shares a word with it
      ['Mercato Centrale, Florence', [at(1, 'Farmacia Mercato Centrale', 'amenity=pharmacy')], []],
      ['Cavour, Florence', [at(1, 'Via Cavour', 'highway=pedestrian')], []],
      ['Via Cavour, Florence', [at(1, 'Via Camillo Cavour', 'highway=residential')], []],
      ['Via Cavour, Florence', [at(1, 'Via Cavour', 'highway=residential')], [1]],
    ])('%s', async (query, candidates, expected) => {
      const { places } = setup(
        byHost({ 'photon.komoot.io': fx.photonAnswer(...candidates), 'nominatim.openstreetmap.org': [] }),
      );
      const found = await settle(places.searchText({ query, near: florence, limit: 2 }));
      expect(found.map((p) => p.id)).toEqual(expected.map((id) => `osm:node/${id}`));
    });

    it('takes what is closest to a pin, whatever it is', async () => {
      const { places } = setup(
        byHost({
          'photon.komoot.io': fx.photonAnswer(
            at(1, 'San Lorenzo', 'amenity=place_of_worship', { lat: 43.7749, lng: 11.2542 }),
            at(2, 'San Lorenzo', 'amenity=restaurant', { lat: 43.7763, lng: 11.2551 }),
          ),
        }),
      );
      const pin = { lat: 43.7762, lng: 11.255 };
      const search = { query: 'San Lorenzo', near: pin, radiusMeters: 500, limit: 1 };
      const found = await settle(places.searchText(search));
      expect(found.map((p) => p.id)).toEqual(['osm:node/2']);
    });
  });

  it('answers under the name that was asked for', async () => {
    const museum = {
      ...fx.nominatimPantheon,
      osm_id: 77,
      type: 'museum',
      namedetails: { name: 'Nijntjemuseum', 'name:en': 'Miffy Museum', old_name: 'Dick Brunahuis' },
    };
    const { places } = setup(
      byHost({ 'photon.komoot.io': fx.photonAnswer(), 'nominatim.openstreetmap.org': [museum] }),
    );
    // whoever asked compares the names once more
    const asked = async (query: string) =>
      (await settle(places.searchText({ query, near: rome, limit: 1 }))).map((p) => p.name);
    await expect(asked('Nijntjemuseum')).resolves.toEqual(['Nijntjemuseum']);
    await expect(asked('Miffy Museum')).resolves.toEqual(['Miffy Museum']);
  });

  it('asks Nominatim when Photon has nothing that fits', async () => {
    const { places, sent } = setup(
      byHost({
        'photon.komoot.io': fx.photonAnswer(fx.colosseumElsewhere),
        'nominatim.openstreetmap.org/search': [fx.nominatimPantheon],
      }),
    );
    const found = await settle(places.searchText({ query: 'Pantheon', near: rome, limit: 1 }));
    expect(hosts(sent)).toEqual(['photon.komoot.io', 'nominatim.openstreetmap.org']);
    expect(Object.fromEntries(sent[1]?.url.searchParams ?? [])).toEqual({
      q: 'Pantheon',
      format: 'jsonv2',
      limit: '5',
      addressdetails: '1',
      extratags: '1',
      namedetails: '1',
      'accept-language': 'en',
      viewbox: '10.679647,40.552533,14.300353,43.247467',
      bounded: '1',
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ id: 'osm:way/60000', name: 'Pantheon', openNow: true });
  });

  it('does not pass off the city as a place inside it', async () => {
    const { places } = setup(
      byHost({
        'photon.komoot.io': fx.photonAnswer(fx.romeCity),
        'nominatim.openstreetmap.org': [],
      }),
    );
    await expect(settle(places.searchText({ query: 'Trattoria Nowhere, Rome', limit: 1 }))).resolves.toEqual(
      [],
    );
    await expect(settle(places.searchText({ query: 'Rome', limit: 1 }))).resolves.toHaveLength(1);
  });

  it('looks a single generic-sounding name up instead of listing the kind', async () => {
    const { places, sent } = setup(
      byHost({ 'photon.komoot.io': fx.photonAnswer(), 'nominatim.openstreetmap.org': [] }),
    );
    await settle(places.searchText({ query: 'The Art Cafe, Rome', near: rome, limit: 1 }));
    expect(hosts(sent)).toEqual(['photon.komoot.io', 'nominatim.openstreetmap.org']);
  });

  it('lists what is nearby through Overpass, notable places first', async () => {
    const near = fx.overpassNode(1, 41.9001, 12.4901, { name: 'Corner Museum', tourism: 'museum' });
    const notable = fx.overpassNode(2, 41.905, 12.49, {
      name: 'Museo Grande',
      'name:en': 'Great Museum',
      tourism: 'museum',
      wikidata: 'Q1',
    });
    const { places, sent } = setup(byHost({ 'overpass-api.de': fx.overpassElements(near, notable) }));
    const found = await settle(places.searchText({ query: 'museums', near: rome }));

    expect(sent).toHaveLength(1);
    expect(sent[0]?.method).toBe('POST');
    expect(sent[0]?.url.href).toBe('https://overpass-api.de/api/interpreter');
    expect(sent[0]?.headers['content-type']).toBe('application/x-www-form-urlencoded');
    const query = overpassQuery(sent[0]);
    expect(query).toMatch(
      /^\[out:json\]\[timeout:10\];\(node\["tourism"="museum"\]\["name"\]\(around:900,41\.90000,12\.49000\);\);out center tags 50;/,
    );
    expect(query).toContain('(relation["tourism"="museum"]["name"](around:6000,41.90000,12.49000););');
    // in English unless another language is asked for, like every other name
    expect(found.map((p) => p.name)).toEqual(['Great Museum', 'Corner Museum']);
  });

  it('finds the closest places of a crowded street, whatever their age and shape', async () => {
    // the service cuts each list by id, points before areas
    const old = Array.from({ length: 300 }, (_, i) =>
      fx.overpassNode(i + 1, 41.9 + 0.008 + i * 1e-6, 12.49, { name: `Old ${i}`, amenity: 'restaurant' }),
    );
    const nextDoor = fx.overpassNode(9_000_001, 41.9001, 12.49, { name: 'Next Door', amenity: 'restaurant' });
    const famous = fx.overpassNode(1000, 41.909, 12.49, {
      name: 'Famous',
      amenity: 'restaurant',
      wikidata: 'Q1',
    });
    const { places } = setup(({ body }) => fx.runOverpass(body, [...old, famous, nextDoor]));
    const found = await settle(
      places.searchText({ query: '', type: 'restaurant', near: rome, radiusMeters: 1500, limit: 3 }),
    );
    expect(found[0]?.name).toBe('Next Door');
    // dinner is wanted here; only for a sight is it worth walking past others
    expect(found.map((p) => p.name)).not.toContain('Famous');
  });

  it('looks in the area that the query names, best known first', async () => {
    const florence = {
      osm_type: 'relation',
      osm_id: 42602,
      lat: '43.7698',
      lon: '11.2556',
      category: 'boundary',
      type: 'administrative',
      namedetails: { name: 'Firenze', 'name:en': 'Florence' },
      boundingbox: ['43.7270', '43.8333', '11.1487', '11.3323'],
    };
    // more of them than one list holds, all mapped before the one that everybody comes for
    const small = Array.from({ length: 200 }, (_, i) =>
      fx.overpassNode(i + 1, 43.7698, 11.2556, { name: `Small ${i}`, tourism: 'museum', wikidata: 'Q1' }),
    );
    const languages = 'en de fr es ja ru zh ko pt nl pl ar he uk sv cs hu fi tr ca da el ro sk'.split(' ');
    const uffizi = fx.overpassNode(9_000_001, 43.7677, 11.2553, {
      name: 'Uffizi',
      tourism: 'museum',
      wikidata: 'Q2',
      ...Object.fromEntries(languages.map((language) => [`name:${language}`, 'Uffizi'])),
    });
    const { places, sent } = setup(({ url, body }) =>
      url.host.startsWith('nominatim') ? [florence] : fx.runOverpass(body, [...small, uffizi]),
    );
    // the trip starts in Rome, but these museums are not wanted there
    const found = await settle(places.searchText({ query: 'museums in Firenze', near: rome, limit: 3 }));
    expect(found.map((p) => p.name)).toEqual(['Uffizi', 'Small 0', 'Small 1']);
    expect(sent[0]?.url.searchParams.get('q')).toBe('Firenze');

    // without a trip as well
    const alone = await settle(places.searchText({ query: 'museums in Florence, Italy', limit: 3 }));
    expect(alone).toHaveLength(3);
  });

  it('finds restaurants by what they serve, and by name when none does', async () => {
    const ramen = { name: 'Ichiran', amenity: 'restaurant', cuisine: 'ramen;noodle' };
    const { places, sent } = setup(({ url, body }) => {
      if (url.host.startsWith('photon')) return fx.photonAnswer(fx.colosseum);
      return fx.overpassElements(
        ...(overpassQuery({ body } as Sent)?.includes('"cuisine"~"ramen"')
          ? [fx.overpassNode(1, 41.9, 12.49, ramen)]
          : []),
      );
    });
    const search = (query: string) => settle(places.searchText({ query, near: rome, limit: 3 }));

    expect((await search('best ramen near me')).map((p) => p.name)).toEqual(['Ichiran']);
    expect(overpassQuery(sent[0])).toContain(
      'node["amenity"="fast_food"]["name"]["cuisine"~"ramen"](around:',
    );

    await settle(places.searchText({ query: 'ramen', type: 'restaurant', near: rome, limit: 3 }));
    expect(overpassQuery(sent.at(-1))).toBe(overpassQuery(sent[0]));

    // nobody serves noodles here, but a place may be called that
    expect((await search('Noodle Bar, Rome')).map((p) => p.name)).toEqual(['Colosseum']);
    expect(sent.at(-1)?.url.host).toBe('photon.komoot.io');
    expect(await search('noodles near me')).toEqual([]);
    expect(sent.at(-1)?.url.host).toBe('overpass-api.de');
  });

  it.each([
    ['nothing of that name is known', []],
    ['the name is a region, whose middle is nowhere', [fx.nominatimTuscany]],
    ['nobody answers', down],
  ])('stays around the trip when %s', async (_case, answer) => {
    const { places, sent } = setup(
      byHost({ 'nominatim.openstreetmap.org': answer, 'overpass-api.de': fx.overpassElements() }),
    );
    await settle(places.searchText({ query: 'beaches in Tuscany', near: rome }));
    expect(overpassQuery(sent.at(-1))).toContain(',41.90000,12.49000)');
  });

  it('widens the search when a village has few notable sights', async () => {
    const famous = fx.overpassNode(1, 41.9, 12.49, { name: 'Tower', tourism: 'attraction', wikidata: 'Q1' });
    const humble = fx.overpassNode(2, 41.9, 12.491, { name: 'Fountain', tourism: 'attraction' });
    const { places, sent } = setup((request) =>
      fx.overpassElements(...(request.body?.includes('wikidata') ? [famous] : [humble, famous])),
    );
    const found = await settle(
      places.searchText({ query: 'things to do', near: rome, radiusMeters: 50_000 }),
    );
    expect(found.map((p) => p.name)).toEqual(['Tower', 'Fountain']);
    expect(sent).toHaveLength(2);
    expect(overpassQuery(sent[1])).not.toContain('wikidata');
    expect(overpassQuery(sent[1])).toContain('(around:20000,');
  });

  it('searches by type alone and keeps unnamed toilets', async () => {
    const { places, sent } = setup(
      byHost({
        'overpass-api.de': fx.overpassElements(fx.overpassNode(9, 41.9, 12.49, { amenity: 'toilets' })),
      }),
    );
    const found = await settle(
      places.searchText({ query: '', type: 'toilets', near: rome, radiusMeters: 300 }),
    );
    expect(overpassQuery(sent[0])).toContain('node["amenity"="toilets"](around:300,41.90000,12.49000);');
    expect(found).toMatchObject([{ id: 'osm:node/9', name: 'Toilets', primaryType: 'toilets' }]);
  });

  it('drops places known to be closed when only open ones are wanted', async () => {
    // TEST_NOW is Monday 2027-03-01, 10:00 in Rome
    const open = fx.overpassNode(1, 41.9, 12.49, { name: 'Open', amenity: 'cafe', opening_hours: '24/7' });
    const hours = 'Tu-Su 09:00-18:00';
    const shut = fx.overpassNode(2, 41.9, 12.491, { name: 'Shut', amenity: 'cafe', opening_hours: hours });
    const unknown = fx.overpassNode(3, 41.9, 12.492, { name: 'Unknown', amenity: 'cafe' });
    const { places } = setup(byHost({ 'overpass-api.de': fx.overpassElements(open, shut, unknown) }));
    const found = await settle(places.searchText({ query: '', type: 'cafe', near: rome, openNow: true }));
    expect(found.map((p) => [p.name, p.openNow])).toEqual([
      ['Open', true],
      ['Unknown', undefined],
    ]);
  });

  it('asks nothing when there is nothing to ask', async () => {
    const { places, sent } = setup(() => undefined);
    await expect(settle(places.searchText({ query: '  ' }))).resolves.toEqual([]);
    await expect(settle(places.searchText({ query: '', type: 'museum' }))).resolves.toEqual([]);
    expect(sent).toHaveLength(0);
  });

  it('uses Nominatim while Photon is down, and fails when nobody could look', async () => {
    const lame = setup(
      byHost({
        'photon.komoot.io': down,
        'nominatim.openstreetmap.org': [fx.nominatimPantheon],
      }),
    );
    await expect(settle(lame.places.searchText({ query: 'Pantheon' }))).resolves.toHaveLength(1);

    // Nominatim looked and found nothing: that is an answer, not a failure
    const unknown = setup(byHost({ 'photon.komoot.io': down, 'nominatim.openstreetmap.org': [] }));
    await expect(settle(unknown.places.searchText({ query: 'Pantheon' }))).resolves.toEqual([]);

    const both = setup(byHost({ 'photon.komoot.io': down, 'nominatim.openstreetmap.org': down }));
    await expect(settle(both.places.searchText({ query: 'Pantheon' }))).rejects.toMatchObject({
      code: 'upstream_error',
    });
  });

  it('does not look up again what Nominatim just told in full', async () => {
    const { places, sent } = setup(
      byHost({
        'photon.komoot.io': fx.photonAnswer(),
        'nominatim.openstreetmap.org': [fx.nominatimPantheon],
      }),
    );
    const [found] = await settle(places.searchText({ query: 'Pantheon, Rome', limit: 2 }));
    const asked = sent.length;
    const details = await settle(places.getDetails(found!.id, { level: 'planning', forDate: '2027-03-06' }));
    expect(details).toMatchObject({ name: 'Pantheon', phone: '+39 06 6830 0230' });
    expect(details?.openingHours).toBeDefined();
    expect(sent).toHaveLength(asked);
    // another language has other names
    await settle(places.getDetails(found!.id, { languageCode: 'it' }));
    expect(sent).toHaveLength(asked + 1);
  });

  it('survives garbage from upstream', async () => {
    const broken = setup(
      byHost({
        'photon.komoot.io': { features: [null, { geometry: {} }, fx.colosseum] },
        'nominatim.openstreetmap.org': { error: 'nope' },
      }),
    );
    await expect(settle(broken.places.searchText({ query: 'Colosseum' }))).resolves.toHaveLength(1);

    const html = setup(() => new Response('<html>rate limited</html>'));
    await expect(settle(html.places.searchText({ query: 'Colosseum' }))).rejects.toMatchObject({
      code: 'upstream_error',
    });
  });
});

describe('open service etiquette', () => {
  it('spaces requests to one service a second apart', async () => {
    const times: number[] = [];
    const { places } = setup(() => {
      times.push(Date.now());
      return fx.photonAnswer(fx.colosseum);
    });
    const start = Date.now();
    await settle(Promise.all(['a', 'b', 'c'].map((q) => places.searchText({ query: `Colosseum ${q}` }))));
    expect(times.map((t) => Math.round((t - start) / 1000))).toEqual([0, 1, 2]);
  });

  it.each([
    ['still does when the public address is written out', 'https://photon.komoot.io/api', 1, 1],
    ["asks the owner's own server for eight at a time", 'http://photon.internal:2322', 8, 20],
  ])('%s', async (_case, photonUrl, atOnce, inOneSecond) => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    const { places, sent } = setup(() => held.then(() => fx.photonAnswer(fx.colosseum)), { photonUrl });
    const searches = Array.from({ length: 20 }, (_, i) => places.searchText({ query: `Colosseum ${i}` }));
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
    const { places, sent } = setup(({ url }) =>
      url.host === 'photon.komoot.io' ? fx.photonAnswer(fx.colosseum) : [fx.nominatimPantheon],
    );
    const plans = Array.from({ length: 12 }, (_, i) => [
      places.searchText({ query: `Colosseum ${i}`, limit: 2 }),
      places.getDetails(`osm:way/${i + 1}`, { level: 'planning' }),
    ]).flat();
    const answered: number[] = [];
    const start = Date.now();
    const person = [
      places.autocomplete({ input: 'Hotel Artemide', kind: 'lodging' }),
      places.searchText({ query: 'Colosseum tickets', limit: 10 }),
      places.getDetails('osm:way/99', { level: 'full' }),
    ].map((answer) => answer.then(() => answered.push(Math.round((Date.now() - start) / 1000))));
    await settle(Promise.all([...plans, ...person]));
    // two of the three ask the same service, where every second turn is theirs
    expect(answered).toEqual([1, 1, 3]);
    expect(sent.at(-1)?.url.href).not.toContain('Artemide');
  });

  it('goes on with the plans while someone types without a pause', async () => {
    const { places } = setup(() => fx.photonAnswer(fx.colosseum));
    let checked = 0;
    const plans = Array.from({ length: 12 }, (_, i) =>
      places.searchText({ query: `Colosseum ${i}`, limit: 2 }).then(() => checked++),
    );
    const typed = Array.from('abcdefghijklmnopqrst', (letter) =>
      places.autocomplete({ input: `Hotel ${letter}`, kind: 'lodging' }),
    );
    await vi.advanceTimersByTimeAsync(23_000);
    expect(checked).toBe(12);
    await settle(Promise.all(typed));
    await Promise.all(plans);
  });

  it('shares queue and cache between providers built from one context', async () => {
    const { ctx, sent } = testContext({}, () => fx.photonAnswer(fx.colosseum));
    await settle(createOsmPlaces(ctx).searchText({ query: 'Colosseum' }));
    await settle(createOsmPlaces(ctx).searchText({ query: 'Colosseum' }));
    expect(sent).toHaveLength(1);
  });

  it('keeps an answer for a day', async () => {
    const { places, sent } = setup(() => fx.photonAnswer(fx.colosseum));
    const search = () => settle(places.searchText({ query: 'Colosseum' }));
    await search();
    vi.advanceTimersByTime(23 * 3_600_000);
    await search();
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(2 * 3_600_000);
    await search();
    expect(sent).toHaveLength(2);
  });

  it('remembers a refusal for ten minutes, not longer', async () => {
    const { places, sent } = setup(() => new Response('bad request', { status: 400 }));
    const search = () => settle(places.searchText({ query: 'Colosseum' })).catch(() => 'failed');
    await search();
    expect(sent).toHaveLength(2);
    // reading the remembered refusal must not renew it
    vi.advanceTimersByTime(6 * 60_000);
    await search();
    expect(sent).toHaveLength(2);
    vi.advanceTimersByTime(5 * 60_000);
    await search();
    expect(sent).toHaveLength(4);
  });

  it('leaves a service alone for a while after it says to slow down', async () => {
    const { places, sent } = setup(() => new Response('slow down', { status: 429 }));
    const search = (query: string) => settle(places.searchText({ query }));
    await expect(search('one')).rejects.toMatchObject({ code: 'rate_limited' });
    expect(sent).toHaveLength(2);
    await expect(search('two')).rejects.toMatchObject({ code: 'rate_limited' });
    expect(sent).toHaveLength(2);
    vi.advanceTimersByTime(61_000);
    await expect(search('two')).rejects.toMatchObject({ code: 'rate_limited' });
    expect(sent).toHaveLength(4);
  });

  it('asks again as soon as an outage may be over, and rests longer while it is not', async () => {
    let broken = true;
    const { places, sent } = setup(() => (broken ? down() : fx.photonAnswer(fx.colosseum)));
    const suggest = () => settle(places.autocomplete({ input: 'Colosseum', kind: 'place' }));
    const failsAfter = async (ms: number, requests: number) => {
      vi.advanceTimersByTime(ms);
      await expect(suggest()).rejects.toThrow();
      expect(sent).toHaveLength(requests);
    };
    await failsAfter(0, 1);
    await failsAfter(4_900, 1);
    await failsAfter(100, 2);
    await failsAfter(9_900, 2);
    await failsAfter(100, 3);

    broken = false;
    vi.advanceTimersByTime(20_000);
    await expect(suggest()).resolves.toHaveLength(1);
  });

  it('gives up on a service that hangs while there is time to ask the next one', async () => {
    const { places, sent } = setup(
      byHost({ 'photon.komoot.io': never, 'nominatim.openstreetmap.org': [fx.nominatimPantheon] }),
    );
    const started = Date.now();
    const took: number[] = [];
    const search = async (query: string) => {
      const found = await places.searchText({ query, limit: 2 });
      took.push(Date.now() - started);
      return found;
    };
    // four at once, as the planner checks the stops of a trip
    const names = ['Pantheon', 'Pantheon, Rome', 'The Pantheon', 'Pantheon, Italy'];
    const found = await settle(Promise.all(names.map(search)));
    expect(found.map((places) => places.length)).toEqual([1, 1, 1, 1]);
    expect(Math.max(...took)).toBeLessThan(8_000);

    // and the ones after that do not wait for it again
    const before = Date.now();
    await settle(places.searchText({ query: 'Pantheon, Lazio', limit: 2 }));
    expect(Date.now() - before).toBeLessThan(2_000);
    expect(hosts(sent).filter((host) => host === 'photon.komoot.io').length).toBeLessThan(4);
  });

  it('lets one request find out whether a service is back, and serves the others elsewhere', async () => {
    let answering = false;
    const { places, sent } = setup(
      byHost({
        'photon.komoot.io': () => (answering ? never() : down()),
        'nominatim.openstreetmap.org': [fx.nominatimPantheon],
      }),
    );
    await settle(places.searchText({ query: 'Pantheon', limit: 2 }));
    answering = true;
    vi.advanceTimersByTime(6_000);
    sent.length = 0;
    const names = ['The Pantheon', 'Pantheon, Rome', 'Pantheon, Italy'];
    await settle(Promise.all(names.map((query) => places.searchText({ query, limit: 2 }))));
    expect(hosts(sent).filter((host) => host === 'photon.komoot.io')).toHaveLength(1);
  });

  it('does not let one slow answer hold up the others', async () => {
    const { places } = setup(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      return fx.photonAnswer(fx.colosseum);
    });
    const started = Date.now();
    const inputs = ['Colosseum a', 'Colosseum b', 'Colosseum c'];
    await settle(Promise.all(inputs.map((input) => places.autocomplete({ input, kind: 'place' }))));
    expect(Date.now() - started).toBeLessThan(6_000);
  });

  it('does not fail one caller because another one left', async () => {
    const { places } = setup(() => fx.photonAnswer(fx.colosseum));
    const controller = new AbortController();
    const first = places.searchText({ query: 'Colosseum', signal: controller.signal });
    const second = places.searchText({ query: 'Colosseum' });
    controller.abort();
    await expect(settle(first)).rejects.toMatchObject({ code: 'aborted' });
    await expect(settle(second)).resolves.toHaveLength(1);
  });

  it('gives up on a long queue instead of answering too late', async () => {
    const { places, sent } = setup(() => fx.photonAnswer(fx.colosseum));
    const work = Array.from({ length: 45 }, (_, i) =>
      places.autocomplete({ input: `Colosseum ${i}`, kind: 'place' }),
    );
    const results = await settle(Promise.allSettled(work));
    // one under way and forty waiting
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(4);
    expect(sent).toHaveLength(41);
  });

  it('stops when the caller gives up, and does not remember that as a failure', async () => {
    const { places, sent } = setup(() => fx.photonAnswer(fx.colosseum));
    const controller = new AbortController();
    const first = places.searchText({ query: 'a Colosseum' });
    const second = places.searchText({ query: 'b Colosseum', signal: controller.signal });
    controller.abort();
    await expect(settle(second)).rejects.toMatchObject({ code: 'aborted' });
    await settle(first);
    expect(sent.map((r) => r.url.searchParams.get('q'))).toEqual(['a Colosseum']);
    await expect(settle(places.searchText({ query: 'b Colosseum' }))).resolves.toBeDefined();
    expect(sent).toHaveLength(2);
  });
});

describe('prefetch', () => {
  const listed = (osmId: string) => ({
    ...fx.nominatimPantheon,
    osm_id: Number(osmId.slice(1)),
    name: `Place ${osmId}`,
    namedetails: {},
  });
  /** Knows every way except number 3, which only Overpass has. */
  const answers: Responder = ({ url }) =>
    url.host === 'overpass-api.de'
      ? fx.overpassElements(fx.overpassNode(3, 41.9, 12.49, { name: 'Unlisted', amenity: 'cafe' }))
      : (url.searchParams.get('osm_ids') ?? '')
          .split(',')
          .filter((osmId) => osmId !== 'W3')
          .map(listed);
  const asked = (sent: Sent[]) => sent.map((r) => r.url.searchParams.get('osm_ids') ?? r.url.host);

  it('reads many places in one request, which the details then come from', async () => {
    const { places, sent } = setup(answers);
    const ids = ['osm:way/1', 'osm:way/2', 'osm:way/1', 'osm:way/3', 'osm:geonames/9', 'elsewhere'];
    await settle(Promise.resolve(places.prefetch?.(ids)));
    expect(asked(sent)).toEqual(['W1,W2,W3']);

    const found = await settle(Promise.all([1, 2, 3].map((n) => places.getDetails(`osm:way/${n}`))));
    expect(found.map((p) => p?.name)).toEqual(['Place W1', 'Place W2', 'Unlisted']);
    expect(asked(sent)).toEqual(['W1,W2,W3', 'overpass-api.de']);
  });

  it('asks for fifty at once, and not again for what is on file', async () => {
    const { places, sent } = setup(answers);
    await settle(places.getDetails('osm:way/10'));
    const ids = Array.from({ length: 62 }, (_, i) => `osm:way/${i + 10}`);
    await settle(Promise.resolve(places.prefetch?.(ids)));
    expect(asked(sent).map((list) => list.split(',').length)).toEqual([1, 50, 11]);
    await settle(Promise.resolve(places.prefetch?.(ids)));
    expect(sent).toHaveLength(3);
  });

  it('leaves everything to be asked for when a server takes fewer', async () => {
    const { places, sent } = setup((request) =>
      request.url.search.includes('%2C') ? new Response('too many ids', { status: 400 }) : answers(request),
    );
    await expect(
      settle(Promise.resolve(places.prefetch?.(['osm:way/1', 'osm:way/2']))),
    ).rejects.toMatchObject({ code: 'upstream_error' });
    await expect(settle(places.getDetails('osm:way/2'))).resolves.toMatchObject({ name: 'Place W2' });
    expect(asked(sent)).toEqual(['W1,W2', 'W2']);
  });
});

describe('getDetails', () => {
  const details = () =>
    setup(
      byHost({
        'nominatim.openstreetmap.org/lookup': [fx.nominatimPantheon],
        'www.wikidata.org': fx.wikidataPantheon,
        'en.wikipedia.org': fx.wikipediaPantheon,
        'commons.wikimedia.org': fx.commonsPantheon,
      }),
    );

  it('looks the object up and maps its tags', async () => {
    const { places, sent } = details();
    const place = await settle(
      places.getDetails('osm:way/60000', { level: 'planning', forDate: '2027-03-06' }),
    );

    expect(sent).toHaveLength(1);
    expect(sent[0]?.url.origin + (sent[0]?.url.pathname ?? '')).toBe(
      'https://nominatim.openstreetmap.org/lookup',
    );
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual({
      osm_ids: 'W60000',
      format: 'jsonv2',
      addressdetails: '1',
      extratags: '1',
      namedetails: '1',
      'accept-language': 'en',
    });
    expect(place).toMatchObject({
      provider: 'osm',
      id: 'osm:way/60000',
      name: 'Pantheon',
      address: 'Piazza della Rotonda, 00186 Rome, Italy',
      timeZone: 'Europe/Rome',
      websiteUri: 'https://www.pantheonroma.example/visit',
      phone: '+39 06 6830 0230',
      accessibility: { wheelchairAccessibleEntrance: true, wheelchairAccessibleRestroom: false },
      attributions: ['© OpenStreetMap contributors'],
    });
    expect(place?.openingHours?.weekdayDescriptions?.slice(5)).toEqual([
      'Saturday: 09:00 – 19:00',
      'Sunday: 09:00 – 13:00',
    ]);
    // TEST_NOW is Monday 10:00 in Rome, although the hours were asked for Saturday's week
    expect(place?.openNow).toBe(true);
    expect(place?.wikipediaUrl).toBeUndefined();
  });

  it('adds the article and a credited Wikimedia photo to a full view', async () => {
    const { places, sent } = details();
    const place = await settle(places.getDetails('osm:way/60000', { level: 'full', languageCode: 'en-GB' }));

    expect(sent.map((r) => r.url.href)).toEqual([
      expect.stringContaining('/lookup?osm_ids=W60000'),
      'https://www.wikidata.org/w/api.php?action=wbgetentities&ids=Q99309&props=sitelinks&format=json',
      'https://en.wikipedia.org/api/rest_v1/page/summary/Pantheon%2C_Rome',
      'https://commons.wikimedia.org/w/api.php?action=query&titles=File%3APantheon_front.jpg&prop=imageinfo&iiprop=url%7Cextmetadata&iiurlwidth=800&format=json&formatversion=2',
    ]);
    expect(place?.openNow).toBe(true);
    expect(place?.blurb).toBe(
      'The Pantheon is a former Roman temple and, since 609 AD, a Catholic church in Rome.',
    );
    expect(place?.wikipediaUrl).toBe('https://en.wikipedia.org/wiki/Pantheon,_Rome');
    expect(place?.attributions).toEqual([
      '© OpenStreetMap contributors',
      'Text from Wikipedia, CC BY-SA 4.0',
    ]);
    // a direct Wikimedia address: it may be stored, unlike anything behind our photo proxy
    expect(place?.photo).toEqual({
      url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/aa/Pantheon_front.jpg/800px-Pantheon_front.jpg',
      widthPx: 800,
      heightPx: 533,
      attributions: [
        {
          name: 'Jane & Co (CC BY-SA 4.0)',
          url: 'https://commons.wikimedia.org/wiki/File:Pantheon_front.jpg',
        },
      ],
      source: 'wikimedia',
    });
    expect(place?.photos).toEqual([place?.photo]);
  });

  it('does without Wikipedia when it fails, and skips photos that are not free', async () => {
    const failing = setup(
      byHost({
        'nominatim.openstreetmap.org': [fx.nominatimPantheon],
        'www.wikidata.org': down,
        'it.wikipedia.org': down,
      }),
    );
    await expect(
      settle(failing.places.getDetails('osm:way/60000', { level: 'full' })),
    ).resolves.toMatchObject({
      name: 'Pantheon',
      attributions: ['© OpenStreetMap contributors'],
    });

    const fairUse = 'https://upload.wikimedia.org/wikipedia/en/thumb/a/aa/Logo.jpg/330px-Logo.jpg';
    const notFree = setup(
      byHost({
        'nominatim.openstreetmap.org': [fx.nominatimPantheon],
        'www.wikidata.org': fx.wikidataPantheon,
        'en.wikipedia.org': {
          ...fx.wikipediaPantheon,
          thumbnail: { source: fairUse },
          originalimage: undefined,
        },
      }),
    );
    const place = await settle(notFree.places.getDetails('osm:way/60000', { level: 'full' }));
    expect(place?.blurb).toBeTruthy();
    expect(place?.photo).toBeUndefined();
  });

  it('survives a tag that no URL can carry', async () => {
    const broken = { ...fx.nominatimPantheon, extratags: { wikipedia: 'en:\ud800' } };
    const { places } = setup(byHost({ 'nominatim.openstreetmap.org': [broken] }));
    await expect(settle(places.getDetails('osm:way/60000', { level: 'full' }))).resolves.toMatchObject({
      name: 'Pantheon',
    });
  });

  it('reads attributes and refuses a script as a website', async () => {
    const { places } = setup(byHost({ 'nominatim.openstreetmap.org': [fx.nominatimTrattoria] }));
    const place = await settle(places.getDetails('osm:node/4400'));
    expect(place?.websiteUri).toBeUndefined();
    expect(place?.accessibility).toBeUndefined();
    expect(place?.address).toBe('Via dei Vascellari 29, Rome, Italy');
    expect(place?.attributes).toEqual({
      servesVegetarianFood: true,
      servesVeganFood: false,
      outdoorSeating: true,
      reservable: false,
      takeout: true,
    });
  });

  it.each([
    ['vegan', { servesVegetarianFood: true, servesVeganFood: true }],
    ['pizza;vegetarian', { servesVegetarianFood: true }],
    ['pizza', undefined],
  ])('takes "%s" as the cuisine for what is served', async (cuisine, expected) => {
    const tagged = { ...fx.nominatimTrattoria, extratags: { cuisine } };
    const { places } = setup(byHost({ 'nominatim.openstreetmap.org': [tagged] }));
    expect((await settle(places.getDetails('osm:node/4400')))?.attributes).toEqual(expected);
  });

  it('falls back to Overpass when Nominatim has no answer', async () => {
    const { places, sent } = setup(
      byHost({
        'nominatim.openstreetmap.org': [],
        'overpass-api.de': fx.overpassElements(
          fx.overpassNode(7, 41.9, 12.49, { name: 'Bench', amenity: 'bench' }),
        ),
      }),
    );
    await expect(settle(places.getDetails('osm:node/7'))).resolves.toMatchObject({ name: 'Bench' });
    expect(new URLSearchParams(sent[1]?.body).get('data')).toBe(
      '[out:json][timeout:10];node(7);out center tags;',
    );
  });

  it('answers null for an object that is gone and for ids that are not ours', async () => {
    const { places, sent } = setup(
      byHost({ 'nominatim.openstreetmap.org': [], 'overpass-api.de': fx.overpassElements() }),
    );
    await expect(settle(places.getDetails('osm:node/1'))).resolves.toBeNull();
    const asked = sent.length;
    for (const id of ['ChIJrRMgU7ZhLxMRxAOFkC7I8Sg', 'osm:node/1);(node', 'osm:node/', 'mock-1']) {
      await expect(settle(places.getDetails(id))).resolves.toBeNull();
    }
    expect(sent).toHaveLength(asked);
  });

  it('looks a destination suggestion up again', async () => {
    const { places, sent } = setup(
      byHost({ 'geocoding-api.open-meteo.com/v1/get': fx.openMeteoRome.results[0] }),
    );
    const place = await settle(places.getDetails('osm:geonames/3169070', { languageCode: 'fr' }));
    expect(sent[0]?.url.href).toBe('https://geocoding-api.open-meteo.com/v1/get?id=3169070&language=fr');
    expect(place).toMatchObject({
      id: 'osm:geonames/3169070',
      name: 'Rome',
      address: 'Lazio, Italy',
      timeZone: 'Europe/Rome',
    });
  });

  it('answers null for a city that the table no longer has', async () => {
    const gone = () => Response.json({ error: true, reason: 'Location ID not found.' }, { status: 400 });
    const { places } = setup(byHost({ 'geocoding-api.open-meteo.com/v1/get': gone }));
    await expect(settle(places.getDetails('osm:geonames/99999999'))).resolves.toBeNull();
  });
});

describe('autocomplete', () => {
  it('suggests destinations from the city table', async () => {
    const { places, sent } = setup(byHost({ 'geocoding-api.open-meteo.com/v1/search': fx.openMeteoRome }));
    const suggestions = await settle(places.autocomplete({ input: 'Ro', kind: 'destination' }));
    expect(sent[0]?.url.href).toBe(
      'https://geocoding-api.open-meteo.com/v1/search?name=Ro&count=8&language=en&format=json',
    );
    expect(suggestions[0]).toEqual({
      provider: 'osm',
      placeId: 'osm:geonames/3169070',
      primaryText: 'Rome',
      secondaryText: 'Lazio, Italy',
      types: ['locality'],
      location: { lat: 41.89193, lng: 12.51133 },
      countryCode: 'IT',
    });
  });

  it('uses the commercial host and key without putting the key in the cache key', async () => {
    const { places, sent } = setup(() => fx.openMeteoRome, { openMeteoApiKey: 'meteo-key' });
    await settle(places.autocomplete({ input: 'Rome', kind: 'destination' }));
    expect(sent[0]?.url.host).toBe('customer-geocoding-api.open-meteo.com');
    expect(sent[0]?.url.searchParams.get('apikey')).toBe('meteo-key');
  });

  describe('of destinations', () => {
    const town = (name: string, admin1: string, population: number, at: [number, number]) => ({
      id: population + 1,
      name,
      latitude: at[0],
      longitude: at[1],
      feature_code: 'PPL',
      country_code: 'XX',
      population,
      admin1,
      country: 'Somewhere',
    });
    const region = (name: string, osm_value: string, at: [number, number], state?: string) =>
      fx.photonFeature(at[1], at[0], {
        osm_type: 'R',
        osm_id: Math.round(at[0] * 100),
        osm_key: 'place',
        osm_value,
        name,
        country: 'Italy',
        countrycode: 'IT',
        ...(state ? { state } : {}),
      });
    const tuscany = region('Tuscany', 'state', [43.46, 11.14]);

    const suggest = async (input: string, cities: unknown, photon: unknown) => {
      const { places, sent } = setup(byHost({ 'geocoding-api': cities, photon }));
      const found = await settle(places.autocomplete({ input, kind: 'destination' }));
      return { texts: found.map((s) => [s.primaryText, s.secondaryText].join(', ')), sent };
    };

    it('puts a region before the towns that have its name', async () => {
      const cities = { results: [town('Tuscany', 'Alberta', 19_884, [51.12, -114.24])] };
      const { texts, sent } = await suggest('Tuscany', cities, fx.photonAnswer(tuscany));
      expect(texts).toEqual(['Tuscany, Italy', 'Tuscany, Alberta, Somewhere']);
      expect(sent[1]?.url.searchParams.getAll('osm_tag')).toEqual(
        expect.arrayContaining(['place:state', 'place:region', 'place:island', 'natural:water']),
      );
      expect(sent[1]?.url.searchParams.getAll('osm_tag')).not.toContain('place:city');
    });

    it('offers it while its name is being typed, and by its local name', async () => {
      const cities = { results: [town('Tuscaloosa', 'Alabama', 98_332, [33.2, -87.57])] };
      await expect(suggest('Tusc', cities, fx.photonAnswer(tuscany))).resolves.toMatchObject({
        texts: ['Tuscany, Italy', 'Tuscaloosa, Alabama, Somewhere'],
      });
      const namesake = { results: [town('Toscana', 'Peru', 300, [-9, -75])] };
      await expect(suggest('Toscana', namesake, fx.photonAnswer(tuscany))).resolves.toMatchObject({
        texts: ['Toscana, Peru, Somewhere', 'Tuscany, Italy'],
      });
    });

    it('means the town by the name of its province', async () => {
      const cities = { results: [town('Siena', 'Tuscany', 53_943, [43.32, 11.33])] };
      const province = region('Siena', 'county', [43.2, 11.4], 'Tuscany');
      const lake = region('Lake Siena', 'water', [40, 10]);
      const { texts } = await suggest('siena', cities, fx.photonAnswer(province, lake));
      expect(texts).toEqual(['Siena, Tuscany, Somewhere', 'Lake Siena, Italy']);
    });

    it('does not ask for regions when a large city answers', async () => {
      const cities = { results: [town('Milan', 'Lombardy', 1_371_498, [45.46, 9.19])] };
      const { sent } = await suggest('Mil', cities, fx.photonAnswer());
      expect(hosts(sent)).toEqual(['geocoding-api.open-meteo.com']);
    });

    it('shows the towns when the regions take too long', async () => {
      const cities = { results: [town('Siena', 'Tuscany', 53_943, [43.32, 11.33])] };
      const started = Date.now();
      await expect(suggest('Siena', cities, never)).resolves.toMatchObject({
        texts: ['Siena, Tuscany, Somewhere'],
      });
      expect(Date.now() - started).toBeLessThan(3_000);
    });

    it('takes the towns from the map while the city table is down', async () => {
      const florence = region('Florence', 'city', [43.77, 11.26], 'Tuscany');
      const { texts, sent } = await suggest('Florence', down, fx.photonAnswer(florence));
      expect(texts).toEqual(['Florence, Tuscany, Italy']);
      expect(sent.at(-1)?.url.searchParams.getAll('osm_tag')).toContain('place:city');
      await expect(suggest('Florence', down, down)).rejects.toMatchObject({ code: 'upstream_error' });
    });
  });

  it.each([
    [
      'lodging',
      ['tourism:hotel', 'tourism:hostel', 'tourism:guest_house', 'tourism:apartment', 'tourism:motel'],
    ],
    [
      'transit_hub',
      ['aeroway:aerodrome', 'railway:station', 'amenity:bus_station', 'amenity:ferry_terminal'],
    ],
    ['place', []],
  ] as const)('filters %s suggestions by tag', async (kind, tags) => {
    const { places, sent } = setup(() => fx.photonAnswer(fx.colosseum));
    await settle(places.autocomplete({ input: 'Colo', kind, near: rome }));
    expect(sent[0]?.url.searchParams.getAll('osm_tag')).toEqual(tags);
    expect(sent[0]?.url.searchParams.get('lat')).toBe('41.9');
    expect(sent[0]?.url.searchParams.get('limit')).toBe('8');
  });

  it('maps suggestions and finds a flat by its address', async () => {
    const flat = fx.photonFeature(12.48, 41.89, {
      osm_type: 'N',
      osm_id: 55,
      osm_key: 'place',
      osm_value: 'house',
      street: 'Via Giulia',
      housenumber: '12',
      city: 'Rome',
      country: 'Italy',
      countrycode: 'IT',
    });
    const { places, sent } = setup((request) =>
      fx.photonAnswer(...(request.url.searchParams.has('osm_tag') ? [] : [flat])),
    );
    const suggestions = await settle(places.autocomplete({ input: 'Via Giulia 12', kind: 'lodging' }));
    expect(sent).toHaveLength(2);
    expect(suggestions).toEqual([
      {
        provider: 'osm',
        placeId: 'osm:node/55',
        primaryText: 'Via Giulia 12',
        secondaryText: 'Rome, Italy',
        types: ['house', 'place=house'],
        location: { lat: 41.89, lng: 12.48 },
        countryCode: 'IT',
      },
    ]);
  });

  it('waits for enough letters', async () => {
    const { places, sent } = setup(() => undefined);
    await expect(settle(places.autocomplete({ input: 'R', kind: 'destination' }))).resolves.toEqual([]);
    await expect(settle(places.autocomplete({ input: 'Ro', kind: 'place' }))).resolves.toEqual([]);
    expect(sent).toHaveLength(0);
  });
});

describe('lookupOsmHours', () => {
  const at = { lat: 41.8986, lng: 12.4768 };
  const nearby = fx.overpassElements(
    fx.overpassNode(1, 41.8986, 12.4769, { name: 'Bar del Pantheon Shop', opening_hours: '24/7' }),
    fx.overpassNode(2, 41.8987, 12.4768, { name: 'Pantheon', opening_hours: 'Mo-Su 09:00-19:00' }),
    fx.overpassNode(3, 41.8986, 12.4768, { name: 'Armando al Pantheon', opening_hours: 'Mo-Sa 12:00-23:00' }),
  );

  it('ignores the city in our own label', async () => {
    const { ctx } = testContext({}, () => nearby);
    const found = await settle(
      lookupOsmHours(ctx, { name: 'Armando al Pantheon, Rome, Italy', location: at }),
    );
    expect(found?.osmId).toBe('osm:node/3');
  });

  it('takes the hours of the feature with the matching name', async () => {
    const { ctx, sent } = testContext({}, () => nearby);
    const found = await settle(lookupOsmHours(ctx, { name: 'Visit the Pantheon', location: at }));
    expect(new URLSearchParams(sent[0]?.body).get('data')).toBe(
      '[out:json][timeout:10];(' +
        'nwr["opening_hours"]["name"](around:80,41.89860,12.47680);' +
        'way["opening_hours"]["name"](around:250,41.89860,12.47680);' +
        'rel["opening_hours"]["name"](around:250,41.89860,12.47680);' +
        ');out center tags 300;',
    );
    expect(found?.osmId).toBe('osm:node/2');
    expect(found?.openingHours.weekdayDescriptions?.[0]).toBe('Monday: 09:00 – 19:00');
  });

  it('finds a palace around the pin, but not the next branch of a shop', async () => {
    const away = { type: 'way', center: { lat: 41.9004, lon: 12.4768 } };
    const { ctx } = testContext({}, () =>
      fx.overpassElements(
        {
          ...away,
          id: 1,
          tags: { name: 'Grand Palace', tourism: 'museum', opening_hours: 'Mo-Su 10:00-18:00' },
        },
        { ...away, id: 2, tags: { name: 'Grand Palace Gallery', tourism: 'gallery', opening_hours: '24/7' } },
        {
          ...away,
          id: 3,
          tags: { name: 'Super Mart', shop: 'supermarket', opening_hours: 'Mo-Sa 08:00-20:00' },
        },
      ),
    );
    const idOf = async (name: string) => (await settle(lookupOsmHours(ctx, { name, location: at })))?.osmId;
    await expect(idOf('Grand Palace')).resolves.toBe('osm:way/1');
    await expect(idOf('Super Mart')).resolves.toBeUndefined();
    await expect(idOf('Palace Gallery')).resolves.toBeUndefined();
  });

  it('prefers no answer to a wrong one', async () => {
    const { ctx } = testContext({}, () => nearby);
    await expect(settle(lookupOsmHours(ctx, { name: 'Sant Eustachio', location: at }))).resolves.toBeNull();
    await expect(settle(lookupOsmHours(ctx, { name: '  ', location: at }))).resolves.toBeNull();
  });

  it('never throws', async () => {
    const { ctx } = testContext({}, () => new Response('down', { status: 500 }));
    await expect(settle(lookupOsmHours(ctx, { name: 'Pantheon', location: at }))).resolves.toBeNull();
    const remark = testContext({}, () => ({ elements: [], remark: 'runtime error: Query timed out' }));
    await expect(settle(lookupOsmHours(remark.ctx, { name: 'Pantheon', location: at }))).resolves.toBeNull();
  });
});
