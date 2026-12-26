import { beforeEach, describe, expect, it } from 'vitest';
import type { PlaceTextSearch } from '../../types.ts';
import { createOsmPlaces } from './osm.ts';
import { down, fakeClock, hosts, onMap, settle, testContext, type Responder } from './testkit.ts';
import * as fx from './__fixtures__/open.ts';
import type { Spot } from './__fixtures__/openMap.ts';

const PHOTON = 'photon.komoot.io';
const NOMINATIM = 'nominatim.openstreetmap.org';

const rome = { lat: 41.9, lng: 12.49 };
const florence = { lat: 43.7698, lng: 11.2556 };

function setup(respond: Responder) {
  const { ctx, sent } = testContext({}, respond);
  const places = createOsmPlaces(ctx);
  const search = (query: string, more: Partial<PlaceTextSearch> = {}) =>
    settle(places.searchText({ query, limit: 5, ...more }));
  const names = async (query: string, more?: Partial<PlaceTextSearch>) =>
    (await search(query, more)).map((place) => place.name);
  return { sent, search, names };
}

/** Something `north` meters north of `from`. */
function spot(
  id: number,
  kind: string,
  name: string | undefined,
  {
    from = rome,
    north = 0,
    city = 'Rome',
    tags = {},
    ...more
  }: Partial<Spot> & {
    from?: typeof rome;
    north?: number;
    city?: string;
  } = {},
): Spot {
  const [key = '', value = ''] = kind.split('=');
  return {
    ref: `node/${id}`,
    at: { lat: from.lat + north / 111_320, lng: from.lng },
    address: { city, country: 'Italy' },
    tags: { [key]: value, ...(name && { name }), ...tags },
    ...more,
  };
}

const known = { wikidata: 'Q1' };

beforeEach(fakeClock);

describe('what is close to a point', () => {
  const cafes = [
    spot(1, 'amenity=cafe', 'Far Café', { north: 1200 }),
    spot(2, 'amenity=cafe', 'Next Door', { north: 60 }),
    spot(3, 'amenity=cafe', 'Famous Café', { north: 700, tags: known, importance: 0.4 }),
    spot(4, 'amenity=cafe', 'Another Town', { north: 5000 }),
    spot(5, 'amenity=restaurant', 'Dinner', { north: 10 }),
  ];

  it('comes from Nominatim, the closest first', async () => {
    const { sent, names } = setup(onMap(cafes));
    // coffee is wanted here: a famous one is not worth walking past others
    expect(await names('coffee', { near: rome })).toEqual(['Next Door', 'Famous Café', 'Far Café']);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url.href).toContain('https://nominatim.openstreetmap.org/search?q=');
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual({
      q: '[amenity=cafe] 41.90000,12.49000',
      limit: '40',
      format: 'jsonv2',
      addressdetails: '1',
      extratags: '1',
      namedetails: '1',
      'accept-language': 'en',
    });
  });

  it('is what the panel shows by type and radius alone', async () => {
    const { names } = setup(onMap(cafes));
    expect(await names('', { type: 'cafe', near: rome, radiusMeters: 1000 })).toEqual([
      'Next Door',
      'Famous Café',
    ]);
  });

  it('comes from Photon while Nominatim is down', async () => {
    const { sent, names } = setup(onMap(cafes, { [NOMINATIM]: down }));
    expect(await names('', { type: 'cafe', near: rome, radiusMeters: 1000 })).toEqual([
      'Next Door',
      'Famous Café',
    ]);
    const url = sent.find((request) => request.url.host === PHOTON)?.url;
    expect(url?.pathname).toBe('/reverse');
    expect(Object.fromEntries(url?.searchParams ?? [])).toEqual({
      lat: '41.9',
      lon: '12.49',
      radius: '1',
      include: 'osm.amenity.cafe',
      limit: '50',
    });
  });

  it('asks for every tag of a kind at once, and Photon where there are too many', async () => {
    const drinks = [
      spot(1, 'amenity=pub', 'The Fiddler', { north: 200 }),
      spot(2, 'amenity=bar', 'Freni', { north: 100 }),
      spot(3, 'amenity=biergarten', 'Garten', { north: 300 }),
    ];
    const bars = setup(onMap(drinks));
    expect(await bars.names('', { type: 'bar', near: rome })).toEqual(['Freni', 'The Fiddler', 'Garten']);
    expect(hosts(bars.sent)).toEqual([NOMINATIM, NOMINATIM, NOMINATIM]);

    const sights = setup(onMap([spot(1, 'place=square', 'Piazza Navona', { north: 100, tags: known })]));
    expect(await sights.names('', { type: 'attraction', near: rome })).toEqual(['Piazza Navona']);
    // the last one is for all that Nominatim knows about what Photon found
    expect(hosts(sights.sent)).toEqual([PHOTON, NOMINATIM]);
    expect(sights.sent[0]?.url.searchParams.get('include')?.split(',')).toEqual(
      expect.arrayContaining(['osm.tourism.museum', 'osm.place.square', 'osm.amenity.fountain']),
    );
  });

  it('needs no name where nobody gives one', async () => {
    const { sent, search } = setup(onMap([spot(9, 'amenity=toilets', undefined, { north: 40 })]));
    await expect(search('', { type: 'toilets', near: rome, radiusMeters: 300 })).resolves.toMatchObject([
      { id: 'osm:node/9', name: 'Toilets', primaryType: 'toilets' },
    ]);
    // Photon does not know them, so it is not asked when there are none
    await expect(search('', { type: 'atm', near: rome })).resolves.toEqual([]);
    expect(hosts(sent)).toEqual([NOMINATIM, NOMINATIM]);
  });

  it('leaves out what is known to be closed when only open places are wanted', async () => {
    // TEST_NOW is Monday 2027-03-01, 10:00 in Rome
    const hours = (opening_hours: string) => ({ tags: { opening_hours } });
    const { search } = setup(
      onMap([
        spot(1, 'amenity=cafe', 'Open', { north: 10, ...hours('24/7') }),
        spot(2, 'amenity=cafe', 'Shut', { north: 20, ...hours('Tu-Su 09:00-18:00') }),
        spot(3, 'amenity=cafe', 'Unknown', { north: 30 }),
      ]),
    );
    const found = await search('', { type: 'cafe', near: rome, openNow: true });
    expect(found.map((place) => [place.name, place.openNow])).toEqual([
      ['Open', true],
      ['Unknown', undefined],
    ]);
  });

  it('puts sights with an article first, and has only those when there are some', async () => {
    const fountain = spot(1, 'tourism=attraction', 'Nameless Fountain', { north: 10 });
    const tower = (id: number) =>
      spot(id, 'tourism=attraction', `Tower ${id}`, { north: 100 * id, tags: known });
    const village = setup(onMap([fountain, tower(2)]));
    expect(await village.names('things to do', { near: rome })).toEqual(['Tower 2', 'Nameless Fountain']);
    const town = setup(onMap([fountain, tower(4), tower(2), tower(3)]));
    expect(await town.names('things to do', { near: rome })).toEqual(['Tower 2', 'Tower 3', 'Tower 4']);
  });
});

describe('the best of an area', () => {
  const inFlorence = { from: florence, city: 'Florence' };
  const city: Spot = {
    ref: 'relation/42602',
    at: florence,
    tags: { boundary: 'administrative', name: 'Firenze', 'name:en': 'Florence' },
    address: { state: 'Tuscany', country: 'Italy' },
    importance: 0.8,
    reach: 0.06,
  };
  const museums = [
    spot(1, 'tourism=museum', 'Little Museum', { ...inFlorence, north: 20 }),
    spot(2, 'tourism=museum', 'Bargello', { ...inFlorence, north: 900, tags: known, importance: 0.48 }),
    spot(3, 'tourism=museum', 'Uffizi', {
      ...inFlorence,
      north: 2500,
      // asked for what is closest, Nominatim does not say how well known it is; this does
      tags: { ...known, 'name:de': 'Uffizien', 'name:fr': 'Offices' },
      importance: 0.53,
    }),
    spot(4, 'tourism=museum', 'Vatican Museums', { tags: known, importance: 0.62 }),
  ];

  it('is what Photon knows in it, the best known first', async () => {
    const { sent, names } = setup(onMap([city, ...museums]));
    // the trip starts in Rome, but these are not wanted there
    expect(await names('museums in Firenze', { near: rome })).toEqual([
      'Uffizi',
      'Bargello',
      'Little Museum',
    ]);
    expect(hosts(sent)).toEqual([NOMINATIM, PHOTON, NOMINATIM]);
    expect(sent[0]?.url.searchParams.get('q')).toBe('Firenze');
    expect(Object.fromEntries(sent[1]?.url.searchParams ?? [])).toEqual({
      bbox: '11.1956,43.7098,11.3156,43.8298',
      include: 'osm.tourism.museum',
      limit: '50',
    });
    // without a trip as well
    expect(await names('museums in Florence, Italy')).toHaveLength(3);
  });

  it('is told by Nominatim while Photon is down', async () => {
    const { names } = setup(onMap([city, ...museums], { [PHOTON]: down }));
    expect(await names('museums in Florence', { near: rome })).toEqual([
      'Uffizi',
      'Bargello',
      'Little Museum',
    ]);
  });

  it('is close to its middle when it is dinner', async () => {
    const { names } = setup(
      onMap([
        city,
        spot(1, 'amenity=restaurant', 'Known', { ...inFlorence, north: 1500, tags: known, importance: 0.3 }),
        spot(2, 'amenity=restaurant', 'Close', { ...inFlorence, north: 100 }),
        spot(3, 'amenity=restaurant', 'Out of Town', { ...inFlorence, north: 4000 }),
      ]),
    );
    expect(await names('restaurants in Florence', { near: rome })).toEqual(['Close', 'Known']);
  });

  it('of a region is in that region, however the box around it lies', async () => {
    const tuscany: Spot = {
      ref: 'relation/41977',
      at: { lat: 43.4586, lng: 11.1389 },
      tags: { boundary: 'administrative', name: 'Toscana', 'name:en': 'Tuscany' },
      importance: 0.75,
      reach: 1,
    };
    const beach = (id: number, name: string, state: string, at: typeof rome) => ({
      ...spot(id, 'natural=beach', name),
      at,
      address: { state, country: 'Italy' },
    });
    const { names } = setup(
      onMap([
        tuscany,
        beach(1, 'Feniglia', 'Tuscany', { lat: 42.5, lng: 11.23 }),
        beach(2, 'Cinque Terre', 'Liguria', { lat: 44.1, lng: 10.2 }),
      ]),
    );
    expect(await names('beaches in Tuscany', { near: { lat: 43, lng: 11.5 } })).toEqual(['Feniglia']);
  });

  it.each<[string, Responder]>([
    ['nothing of that name is known', onMap([])],
    ['it is a region, and dinner is wanted', onMap([], { [`${NOMINATIM}/search`]: [fx.nominatimTuscany] })],
    ['nobody tells where it is', onMap([], { [NOMINATIM]: down })],
  ])('is looked for around the trip when %s', async (_case, respond) => {
    const { sent, search } = setup(respond);
    await search('restaurants in Tuscany', { near: rome }).catch(() => []);
    const last = sent.at(-1)?.url.searchParams;
    expect(last?.get('lat') ?? last?.get('q')).toContain('41.9');
  });

  it('is more than what the map shows', async () => {
    // the panel sends the middle of the map and how far it reaches along with every question
    const { names } = setup(onMap([city, ...museums]));
    expect(await names('museums in Florence', { near: rome, radiusMeters: 1500 })).toEqual([
      'Uffizi',
      'Bargello',
      'Little Museum',
    ]);
  });
});

describe('what a restaurant serves', () => {
  const ichiran = spot(1, 'amenity=restaurant', 'Ichiran', { north: 300, tags: { cuisine: 'ramen;noodle' } });
  const pizzeria = spot(2, 'amenity=restaurant', 'Da Baffetto', { north: 50, tags: { cuisine: 'pizza' } });
  const byName = spot(3, 'amenity=fast_food', 'Ramen Bar', { north: 900 });

  it('decides which ones are found, also by their name', async () => {
    const { names, sent } = setup(onMap([ichiran, pizzeria, byName]));
    expect(await names('best ramen near me', { near: rome })).toEqual(['Ichiran', 'Ramen Bar']);
    expect(await names('ramen', { type: 'restaurant', near: rome })).toEqual(['Ichiran', 'Ramen Bar']);
    const url = sent.find((request) => request.url.host === PHOTON)?.url;
    expect(url?.searchParams.get('q')).toBe('ramen');
    expect(url?.searchParams.getAll('osm_tag')).toEqual(['amenity:restaurant', 'amenity:fast_food']);
  });

  it('is not asked for by name when enough of them say so', async () => {
    const many = [1, 2, 3].map((id) => ({
      ...ichiran,
      ref: `node/${id}`,
      tags: { ...ichiran.tags, name: `Ramen ${id}` },
    }));
    const { names, sent } = setup(onMap(many));
    expect(await names('ramen near me', { near: rome, limit: 3 })).toHaveLength(3);
    expect(hosts(sent)).toEqual([NOMINATIM, NOMINATIM]);
  });

  it('can be a part of a name after all', async () => {
    const bar = spot(4, 'amenity=bar', 'Noodle Bar');
    const { names } = setup(onMap([pizzeria, bar]));
    expect(await names('Noodle Bar, Rome', { near: rome })).toEqual(['Noodle Bar']);
    expect(await names('noodles near me', { near: rome })).toEqual([]);
  });
});

describe('a search for a kind of place', () => {
  it('fails only when nobody could look', async () => {
    const nobody = setup(down);
    await expect(nobody.search('museums', { near: rome })).rejects.toMatchObject({ code: 'upstream_error' });
    const nothing = setup(onMap([], { [PHOTON]: down }));
    await expect(nothing.search('museums', { near: rome })).resolves.toEqual([]);
  });

  it('asks nothing when there is nothing to ask', async () => {
    const { search, sent } = setup(() => undefined);
    await expect(search('  ')).resolves.toEqual([]);
    await expect(search('', { type: 'museum' })).resolves.toEqual([]);
    expect(sent).toHaveLength(0);
  });

  it('is a name when only one or two answers are wanted', async () => {
    const cafe = spot(1, 'amenity=cafe', 'The Art Cafe', { north: 100 });
    const { names, sent } = setup(onMap([cafe]));
    expect(await names('The Art Cafe, Rome', { near: rome, limit: 1 })).toEqual(['The Art Cafe']);
    expect(sent[0]?.url.searchParams.get('q')).toBe('The Art Cafe');
  });
});
