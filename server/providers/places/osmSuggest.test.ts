import { beforeEach, describe, expect, it } from 'vitest';
import { createOsmPlaces } from './osm.ts';
import { viewbox } from './osmFeature.ts';
import { down, fakeClock, onMap, settle, testContext, type Responder } from './testkit.ts';
import * as fx from './__fixtures__/open.ts';
import type { Spot } from './__fixtures__/openMap.ts';

const rome = { lat: 41.9, lng: 12.49 };

function setup(respond: Responder, env = {}) {
  const { ctx, sent } = testContext(env, respond);
  return { sent, places: createOsmPlaces(ctx) };
}

beforeEach(fakeClock);

describe('autocomplete', () => {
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
    const { places, sent } = setup(() => fx.photonAnswer(fx.colosseum));
    await expect(settle(places.autocomplete({ input: 'R', kind: 'destination' }))).resolves.toEqual([]);
    await expect(settle(places.autocomplete({ input: 'Ro', kind: 'place' }))).resolves.toEqual([]);
    expect(sent).toHaveLength(0);
    // two of these are a whole name
    await expect(settle(places.autocomplete({ input: '東寺', kind: 'place' }))).resolves.toHaveLength(1);
  });
});
