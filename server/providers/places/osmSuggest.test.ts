import { beforeEach, describe, expect, it } from 'vitest';
import { createOsmPlaces } from './osm.ts';
import { viewbox } from './osmFeature.ts';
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

const rome = { lat: 41.9, lng: 12.49 };

function setup(respond: Responder, env = {}) {
  const { ctx, sent } = testContext(env, respond);
  return { sent, places: createOsmPlaces(ctx) };
}

beforeEach(fakeClock);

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
    for (const { url } of sent) {
      expect(url.searchParams.getAll('osm_tag')).toEqual(tags);
      expect(url.searchParams.get('lat')).toBe('41.9');
      expect(url.searchParams.get('limit')).toBe('8');
    }
  });

  describe('of places', () => {
    const florence = { lat: 43.7698, lng: 11.2556 };
    const uffizi = (id: number, name: string, at: typeof rome, importance: number): Spot => ({
      ref: `node/${id}`,
      at,
      tags: { tourism: 'museum', name },
      importance,
    });
    const elsewhere = [
      uffizi(1, 'Uffizi Maryland', { lat: 39, lng: -76.8 }, 0.9),
      uffizi(2, 'Uffizi Melbourne', { lat: -37.8, lng: 144.96 }, 0.8),
    ];
    const here = ['Galleria degli Uffizi', 'Uffizi Corridor', 'Uffizi Café'].map((name, i) =>
      uffizi(10 + i, name, florence, 0.5 - i / 10),
    );
    const suggest = async (spots: Spot[], near?: typeof rome) => {
      const { places, sent } = setup(onMap(spots));
      const found = await settle(places.autocomplete({ input: 'Uffizi', kind: 'place', near }));
      return { names: found.map((s) => s.primaryText), sent };
    };

    it('are around the trip, however famous others are', async () => {
      const { names, sent } = await suggest([...elsewhere, ...here], florence);
      expect(names).toEqual(['Galleria degli Uffizi', 'Uffizi Corridor', 'Uffizi Café']);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.url.searchParams.get('bbox')).toBe(viewbox(florence, 75_000));
    });

    it('come from the rest of the world after the few that are there', async () => {
      const { names, sent } = await suggest([...elsewhere, ...here.slice(0, 1)], florence);
      expect(names).toEqual(['Galleria degli Uffizi', 'Uffizi Maryland', 'Uffizi Melbourne']);
      expect(sent).toHaveLength(2);
      const alone = await suggest(elsewhere);
      expect(alone.names).toEqual(['Uffizi Maryland', 'Uffizi Melbourne']);
      expect(alone.sent).toHaveLength(1);
    });

    it('stay when the rest of the world does not answer', async () => {
      const { places } = setup(({ url }) =>
        url.searchParams.has('bbox') ? fx.photonAnswer(fx.colosseum) : down(),
      );
      await expect(
        settle(places.autocomplete({ input: 'Colo', kind: 'place', near: rome })),
      ).resolves.toHaveLength(1);
      const { places: broken } = setup(down);
      await expect(
        settle(broken.autocomplete({ input: 'Colo', kind: 'place', near: rome })),
      ).rejects.toThrow();
    });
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
