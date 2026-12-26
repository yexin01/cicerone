import { beforeEach, describe, expect, it } from 'vitest';
import type { PlaceTextSearch } from '../../types.ts';
import { createOsmPlaces } from './osm.ts';
import {
  byHost,
  down,
  fakeClock,
  hosts,
  never,
  onMap,
  settle,
  testContext,
  type Responder,
} from './testkit.ts';
import * as fx from './__fixtures__/open.ts';
import type { Spot } from './__fixtures__/openMap.ts';

const PHOTON = 'photon.komoot.io';
const NOMINATIM = 'nominatim.openstreetmap.org';

const rome = { lat: 41.9, lng: 12.49 };
const florence = { lat: 43.7698, lng: 11.2556 };
const paris = { lat: 48.8567, lng: 2.3522 };
const london = { lat: 51.5074, lng: -0.1278 };

function setup(respond: Responder) {
  const { ctx, sent } = testContext({}, respond);
  const places = createOsmPlaces(ctx);
  /** As the planner looks a stop up. */
  const find = async (query: string, search: Partial<PlaceTextSearch> = {}) =>
    (await settle(places.searchText({ query, limit: 2, ...search }))).map((place) => place.id);
  return { places, sent, find };
}

/** Something on the map: `spot('way/1', 'tourism=museum', 'Uffizi', { ... })`. */
function spot(
  ref: string,
  kinds: string,
  name: string | Record<string, string>,
  { tags = {}, at = florence, city = 'Florence', ...more }: Partial<Spot> & { city?: string } = {},
): Spot {
  const kind = Object.fromEntries(kinds.split(' ').map((tag) => tag.split('=') as [string, string]));
  const names = typeof name === 'string' ? { name } : name;
  return {
    ref,
    at,
    address: { city, country: 'Italy', country_code: 'it' },
    tags: { ...kind, ...names, ...tags },
    ...more,
  };
}

beforeEach(fakeClock);

describe('a famous name', () => {
  /** What the map has under it, and the one that is meant. In the order and with the fame of the real map. */
  const cases: Record<string, { query: string; near: typeof rome; spots: Spot[]; meant: string }> = {
    'is not the street, the board and the hotel next to it': {
      query: 'Colosseum, Rome',
      near: rome,
      spots: [
        spot(
          'way/1',
          'highway=pedestrian',
          { name: 'Colosseo', 'name:en': 'Colosseum' },
          { at: rome, importance: 0.585 },
        ),
        spot(
          'relation/2',
          'historic=archaeological_site tourism=attraction building=amphitheatre',
          { name: 'Colosseo', 'name:en': 'Colosseum' },
          { at: rome, importance: 0.585, tags: { wikidata: 'Q10285' } },
        ),
        spot('node/3', 'tourism=information', 'Colosseum', { at: rome }),
        spot('node/4', 'tourism=hotel', 'Hotel Colosseum', { at: rome }),
        spot('node/5', 'shop=gift', 'Colosseum', { at: rome }),
      ],
      meant: 'relation/2',
    },
    'is the quarter, and not its station or what is there': {
      query: 'Covent Garden, London',
      near: london,
      spots: [
        spot(
          'way/1',
          'amenity=arts_centre tourism=attraction',
          { name: 'Royal Opera House', alt_name: 'Covent Garden' },
          { at: london, importance: 0.619 },
        ),
        spot('node/2', 'place=suburb', 'Covent Garden', { at: london, importance: 0.585 }),
        spot('node/3', 'railway=station', 'Covent Garden', { at: london, importance: 0.467 }),
      ],
      meant: 'node/2',
    },
    'is the temple that everybody comes for, though others have it as their own': {
      query: 'Wat Pho, Bangkok',
      near: { lat: 13.75, lng: 100.5 },
      spots: [
        spot(
          'relation/1',
          'amenity=place_of_worship tourism=attraction',
          { name: 'วัดพระเชตุพน', 'name:en': 'Wat Phra Chetuphon', 'alt_name:en': 'Wat Pho' },
          { at: { lat: 13.7463, lng: 100.4927 }, importance: 0.418 },
        ),
        spot(
          'way/2',
          'amenity=place_of_worship',
          { name: 'วัดโพธิ์', 'name:en': 'Wat Pho' },
          { at: { lat: 13.7689, lng: 100.4271 } },
        ),
        spot(
          'node/3',
          'amenity=ferry_terminal',
          { name: 'ท่าเรือ', 'name:en': 'Wat Pho' },
          { at: { lat: 13.744, lng: 100.4915 } },
        ),
      ],
      meant: 'relation/1',
    },
    'is the viewpoint, and not the office tower that is known by it': {
      query: 'Sky Garden, London',
      near: london,
      spots: [
        spot('way/1', 'office=company building=commercial', 'Sky Garden', {
          at: london,
          importance: 0.444,
          tags: { wikidata: 'Q1' },
        }),
        spot('node/2', 'tourism=viewpoint', 'Sky Garden', {
          at: { lat: 51.5075, lng: -0.1279 },
          tags: { opening_hours: 'Mo-Su 10:00-18:00' },
        }),
      ],
      meant: 'node/2',
    },
    'is the entry with the hours, of two for one monastery': {
      query: 'Jerónimos Monastery, Lisbon',
      near: { lat: 38.7, lng: -9.2 },
      spots: [
        spot(
          'relation/1',
          'building=monastery',
          { name: 'Mosteiro dos Jerónimos', 'name:en': 'Jerónimos Monastery' },
          { at: { lat: 38.6978, lng: -9.2056 } },
        ),
        spot(
          'relation/2',
          'tourism=museum building=monastery',
          { name: 'Mosteiro dos Jerónimos', 'name:en': 'Jerónimos Monastery' },
          { at: { lat: 38.698, lng: -9.2057 }, tags: { opening_hours: 'Mo-Su 10:00-17:30' } },
        ),
        spot('node/3', 'highway=bus_stop', 'Jerónimos Monastery', { at: { lat: 38.6979, lng: -9.2045 } }),
      ],
      meant: 'relation/2',
    },
    'is the square that people know, though a road and a station have it, too': {
      query: 'Times Square, New York',
      near: { lat: 40.75, lng: -73.99 },
      spots: [
        spot('relation/1', 'highway=pedestrian', 'Times Square', {
          at: { lat: 40.757, lng: -73.986 },
          importance: 0.599,
        }),
        spot('way/2', 'place=square tourism=attraction', 'Times Square', {
          at: { lat: 40.7573, lng: -73.9859 },
          importance: 0.599,
        }),
        spot('node/3', 'railway=station', 'Times Square', {
          at: { lat: 40.7556, lng: -73.9858 },
          importance: 0.527,
        }),
      ],
      meant: 'way/2',
    },
    'is the palace outside of the city that everybody visits from there': {
      query: 'Palace of Versailles, Paris',
      near: paris,
      spots: [
        spot('way/1', 'amenity=restaurant', 'Palace of Versailles', { at: paris, city: 'Paris' }),
        spot(
          'relation/2',
          'historic=castle',
          { name: 'Château de Versailles', 'name:en': 'Palace of Versailles' },
          { at: { lat: 48.8049, lng: 2.1204 }, city: 'Versailles', importance: 0.62 },
        ),
      ],
      meant: 'relation/2',
    },
  };

  it.each(Object.entries(cases))('%s', async (_case, { query, near, spots, meant }) => {
    const { find, sent } = setup(onMap(spots));
    expect((await find(query, { near }))[0]).toBe(`osm:${meant}`);
    // and one request was enough to know
    expect(sent).toHaveLength(1);
  });
});

describe('a name among all that is called after it', () => {
  const inPrato = { city: 'Prato', at: { lat: 43.882, lng: 11.0977 } };

  it.each<[string, Spot[], string[]]>([
    [
      'Santa Maria Novella, Florence',
      [
        spot('node/1', 'highway=bus_stop', 'Santa Maria Novella'),
        spot('node/2', 'amenity=parking', 'Santa Maria Novella'),
        spot('node/3', 'railway=station', 'Firenze Santa Maria Novella'),
        spot('node/4', 'tourism=hotel', 'Hotel Santa Maria Novella'),
        spot('node/5', 'shop=perfumery', 'Santa Maria Novella'),
        spot('node/6', 'building=church', 'Basilica of Santa Maria Novella'),
      ],
      ['node/6'],
    ],
    [
      'Santa Maria Novella Station, Florence',
      [
        spot('node/1', 'building=church', 'Santa Maria Novella'),
        spot('node/2', 'railway=station', 'Firenze Santa Maria Novella'),
      ],
      ['node/2'],
    ],
    ['Duomo, Florence', [spot('node/1', 'building=cathedral', 'Duomo di Prato', inPrato)], []],
    [
      'Duomo, Florence',
      [
        spot('node/1', 'building=cathedral', 'Duomo di Prato', inPrato),
        spot('node/2', 'building=cathedral', 'Duomo di Firenze'),
      ],
      ['node/2'],
    ],
    [
      'San Lorenzo, Florence',
      [
        spot('node/1', 'amenity=place_of_worship', 'San Lorenzo', inPrato),
        spot('node/2', 'amenity=restaurant', 'San Lorenzo'),
        spot('node/3', 'amenity=place_of_worship', 'Basilica di San Lorenzo'),
      ],
      ['node/3'],
    ],
    [
      'Trattoria San Lorenzo, Florence',
      [
        spot('node/1', 'amenity=restaurant', 'San Lorenzo'),
        spot('node/2', 'amenity=place_of_worship', 'Basilica di San Lorenzo'),
      ],
      ['node/1'],
    ],
    // the name of a shop or a street that only shares a word with it
    ['Mercato Centrale, Florence', [spot('node/1', 'amenity=pharmacy', 'Farmacia Mercato Centrale')], []],
    ['Cavour, Florence', [spot('way/1', 'highway=pedestrian', 'Via Cavour')], []],
    ['Via Cavour, Florence', [spot('way/1', 'highway=residential', 'Via Camillo Cavour')], []],
    ['Via Cavour, Florence', [spot('way/1', 'highway=residential', 'Via Cavour')], ['way/1']],
    // every town has a restaurant of that name; a mill in the hills there is only one
    [
      'Mercato Centrale, Florence',
      [
        spot('node/1', 'amenity=restaurant', 'Mercato Centrale', {
          ...inPrato,
          at: { lat: 43.93, lng: 10.92 },
        }),
      ],
      [],
    ],
    [
      'Mulino Bianco, Florence',
      [spot('node/1', 'historic=mill', 'Mulino Bianco', { ...inPrato, at: { lat: 43.93, lng: 10.92 } })],
      ['node/1'],
    ],
  ])('%s', async (query, spots, expected) => {
    const { find } = setup(onMap(spots));
    expect(await find(query, { near: florence })).toEqual(expected.map((ref) => `osm:${ref}`));
  });

  it('is what is closest to a pin, whatever that is', async () => {
    const { find } = setup(
      onMap([
        spot('node/1', 'amenity=place_of_worship', 'San Lorenzo', {
          at: { lat: 43.7749, lng: 11.2542 },
          importance: 0.5,
        }),
        spot('node/2', 'amenity=restaurant', 'San Lorenzo', { at: { lat: 43.7763, lng: 11.2551 } }),
      ]),
    );
    const pin = { near: { lat: 43.7762, lng: 11.255 }, radiusMeters: 500 };
    expect((await find('San Lorenzo', pin))[0]).toBe('osm:node/2');
  });
});

describe('what is asked, and in which order', () => {
  const uffizi = spot(
    'way/1',
    'tourism=museum',
    { name: 'Galleria degli Uffizi', 'name:de': 'Uffizien' },
    { importance: 0.53 },
  );
  const asked = (sent: readonly { url: URL }[]) =>
    sent.map(({ url }) => [url.host.split('.')[0], url.searchParams.get('q') ?? url.pathname]);

  it('starts with what signs there call the place, in a box around the trip', async () => {
    const { find, sent } = setup(onMap([uffizi]));
    const search = { near: florence, localName: 'Galleria degli Uffizi' };
    expect(await find('Uffizi Gallery, Florence', search)).toEqual(['osm:way/1']);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url.pathname).toBe('/search');
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual({
      q: 'Galleria degli Uffizi',
      viewbox: '10.758007,43.410476,11.753193,44.129124',
      bounded: '1',
      limit: '20',
      format: 'jsonv2',
      addressdetails: '1',
      extratags: '1',
      namedetails: '1',
      'accept-language': 'en',
    });
  });

  it('goes on with the given name, the other service and the words that are the same in any language', async () => {
    const { find, sent } = setup(onMap([uffizi]));
    expect(await find('Uffizi Gallery, Florence', { near: florence, localName: 'Uffizi Museo' })).toEqual([
      'osm:way/1',
    ]);
    expect(asked(sent)).toEqual([
      ['nominatim', 'Uffizi Museo'],
      ['nominatim', 'Uffizi Gallery'],
      ['photon', 'Uffizi Gallery, Florence'],
      ['nominatim', '/lookup'],
    ]);

    const unanswered = setup(onMap([uffizi], { [PHOTON]: fx.photonAnswer() }));
    expect(await unanswered.find('Uffizi Gallery, Florence', { near: florence })).toEqual(['osm:way/1']);
    expect(asked(unanswered.sent)).toEqual([
      ['nominatim', 'Uffizi Gallery'],
      ['photon', 'Uffizi Gallery, Florence'],
      ['nominatim', 'uffizi'],
    ]);
  });

  it('asks once for a name that is the same there', async () => {
    const { find, sent } = setup(onMap([]));
    expect(await find('Colosseum, Rome', { near: rome, localName: 'colosseum' })).toEqual([]);
    expect(asked(sent)).toEqual([
      ['nominatim', 'Colosseum'],
      ['photon', 'Colosseum, Rome'],
    ]);
  });

  it('does not look for a restaurant by half of its name', async () => {
    const { find, sent } = setup(onMap([spot('node/1', 'amenity=restaurant', 'Trattoria Zaza')]));
    expect(await find('Pizzeria Mario, Florence', { near: florence })).toEqual([]);
    expect(asked(sent).at(-1)).toEqual(['photon', 'Pizzeria Mario, Florence']);
  });

  it('names the town where no point says where to look', async () => {
    const { find, sent } = setup(onMap([uffizi]));
    expect(await find('Uffizien, Florence, Italy')).toEqual(['osm:way/1']);
    expect(asked(sent)).toEqual([['nominatim', 'Uffizien, Florence, Italy']]);
    expect(sent[0]?.url.searchParams.has('viewbox')).toBe(false);
  });

  it('finds a place on the other side of the region, with the names that Photon does not tell', async () => {
    const tower = spot(
      'way/9',
      'man_made=tower tourism=attraction',
      { name: 'Torre pendente', 'name:en': 'Leaning Tower of Pisa' },
      { at: { lat: 43.723, lng: 10.3966 }, city: 'Pisa', importance: 0.6 },
    );
    const { find, places } = setup(onMap([tower]));
    expect(await find('Leaning Tower of Pisa, Pisa', { near: florence })).toEqual(['osm:way/9']);
    const italian = { query: 'Leaning Tower of Pisa, Pisa', near: florence, languageCode: 'it', limit: 1 };
    // in the language of the traveler, unless only another name is the one that was asked for
    await expect(settle(places.searchText(italian))).resolves.toMatchObject([
      { name: 'Leaning Tower of Pisa' },
    ]);
  });
});

describe('when a service is down', () => {
  const pantheon = spot('way/1', 'tourism=attraction', 'Pantheon', {
    at: rome,
    city: 'Rome',
    importance: 0.6,
  });

  it('asks the other one', async () => {
    const noPhoton = setup(onMap([pantheon], { [PHOTON]: down }));
    expect(await noPhoton.find('Pantheon, Rome', { near: rome })).toEqual(['osm:way/1']);
    // Photon knows as much as is needed to find it
    const noNominatim = setup(onMap([pantheon], { [NOMINATIM]: down }));
    expect(await noNominatim.find('Pantheon, Rome', { near: rome })).toEqual(['osm:way/1']);
  });

  it('looks farther with Nominatim where Photon would have', async () => {
    const tower = spot('way/9', 'tourism=attraction', 'Torre pendente', {
      at: { lat: 43.723, lng: 10.3966 },
      city: 'Pisa',
      importance: 0.6,
    });
    const { find, sent } = setup(onMap([tower], { [PHOTON]: down }));
    expect(await find('Torre pendente, Pisa', { near: florence })).toEqual(['osm:way/9']);
    expect(hosts(sent)).toEqual([NOMINATIM, PHOTON, NOMINATIM]);
    expect(sent.at(-1)?.url.searchParams.has('bounded')).toBe(false);
  });

  it('says "not found" when somebody looked, and fails when nobody could', async () => {
    const looked = setup(byHost({ [PHOTON]: down, [NOMINATIM]: [] }));
    expect(await looked.find('Pantheon')).toEqual([]);
    const nobody = setup(down);
    await expect(nobody.find('Pantheon')).rejects.toMatchObject({ code: 'upstream_error' });
  });

  it('gives up on a service that hangs while there is time to ask the next one', async () => {
    const { places, sent } = setup(onMap([pantheon], { [NOMINATIM]: never }));
    const started = Date.now();
    const took: number[] = [];
    // four at once, as the planner checks the stops of a trip
    const names = ['Pantheon', 'Pantheon, Rome', 'The Pantheon', 'Pantheon, Italy'];
    const search = async (query: string) => {
      const found = await places.searchText({ query, near: rome, limit: 2 });
      took.push(Date.now() - started);
      return found;
    };
    const found = await settle(Promise.all(names.map(search)));
    expect(found.map((list) => list.length)).toEqual([1, 1, 1, 1]);
    expect(Math.max(...took)).toBeLessThan(11_000);
    // and nobody waited for it again
    expect(hosts(sent).filter((host) => host === NOMINATIM).length).toBeLessThan(3);
  });
});

describe('a person who searches', () => {
  const spots = [
    spot('node/1', 'tourism=hotel', 'Hotel Colosseum', { at: { lat: 41.899, lng: 12.4955 }, city: 'Rome' }),
    spot(
      'relation/2',
      'historic=archaeological_site tourism=attraction',
      { name: 'Colosseo', 'name:en': 'Colosseum' },
      { at: { lat: 41.8902, lng: 12.4922 }, city: 'Rome', importance: 0.58 },
    ),
    spot('node/3', 'amenity=restaurant', 'Colosseum', { at: { lat: 41.95, lng: 12.6 }, city: 'Rome' }),
  ];

  it('sees all that is called so, the likeliest first', async () => {
    const { find, sent } = setup(onMap(spots));
    expect(await find('Colosseum', { near: rome, limit: 8 })).toEqual([
      'osm:relation/2',
      'osm:node/3',
      'osm:node/1',
    ]);
    // both services at once, and what Photon found completed
    expect(new Set(hosts(sent))).toEqual(new Set([NOMINATIM, PHOTON]));
  });

  it('sees those of the kind that was picked, if there are any', async () => {
    const { find } = setup(onMap(spots));
    expect(await find('Colosseum', { near: rome, type: 'restaurant', limit: 8 })).toEqual(['osm:node/3']);
    expect(await find('Colosseum', { near: rome, type: 'pharmacy', limit: 8 })).toHaveLength(3);
  });

  it('is shown a place by the name in the own language', async () => {
    const { places } = setup(onMap(spots));
    const search = { query: 'Colosseo', near: rome, limit: 8 };
    await expect(settle(places.searchText(search))).resolves.toMatchObject([{ name: 'Colosseum' }]);
  });
});

describe('the name of what was found', () => {
  const museum = spot(
    'way/77',
    'tourism=museum',
    { name: 'Nijntjemuseum', 'name:en': 'Miffy Museum', old_name: 'Dick Brunahuis' },
    { at: rome },
  );

  it('is the one that was asked for', async () => {
    const { places } = setup(onMap([museum]));
    // whoever asked compares the names once more
    const named = async (query: string) =>
      (await settle(places.searchText({ query, near: rome, limit: 1 }))).map((place) => place.name);
    await expect(named('Nijntjemuseum')).resolves.toEqual(['Nijntjemuseum']);
    await expect(named('Miffy Museum')).resolves.toEqual(['Miffy Museum']);
  });

  it('does not pass off the city as a place inside it', async () => {
    const city = spot(
      'relation/41485',
      'place=city',
      { name: 'Roma', 'name:en': 'Rome' },
      { at: rome, city: 'Rome', importance: 0.8 },
    );
    const { find } = setup(onMap([city]));
    expect(await find('Trattoria Nowhere, Rome', { limit: 1 })).toEqual([]);
    expect(await find('Rome', { limit: 1 })).toEqual(['osm:relation/41485']);
  });
});
