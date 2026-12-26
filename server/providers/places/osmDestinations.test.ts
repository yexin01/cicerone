import { beforeEach, describe, expect, it } from 'vitest';
import { createOsmPlaces } from './osm.ts';
import { byHost, down, fakeClock, hosts, never, settle, testContext, type Responder } from './testkit.ts';
import * as fx from './__fixtures__/open.ts';

type At = [lat: number, lng: number];

/** A row of the city table. */
const row = (name: string, people: number, at: At, more: Record<string, unknown> = {}) => ({
  id: Math.round(Math.abs(at[0] * 1e4 + at[1])) + 1,
  name,
  latitude: at[0],
  longitude: at[1],
  feature_code: 'PPL',
  country_code: 'XX',
  population: people,
  admin1: 'Province',
  country: 'Somewhere',
  ...more,
});

/** Something on the map, `[key, value]` being its tag. */
const onMap = (
  name: string,
  [osm_key, osm_value]: [string, string],
  at: At,
  more: Record<string, unknown> = {},
) =>
  fx.photonFeature(at[1], at[0], {
    osm_type: 'R',
    osm_id: Math.round(Math.abs(at[0] * 1e4 + at[1])) + 1,
    osm_key,
    osm_value,
    name,
    country: 'Italy',
    countrycode: 'IT',
    ...more,
  });

function setup(respond: Responder, env = {}) {
  const { ctx, sent } = testContext(env, respond);
  const places = createOsmPlaces(ctx);
  const suggest = (input: string) => settle(places.autocomplete({ input, kind: 'destination' }));
  return { sent, suggest };
}

/** What is offered for `input`, one line each, when the two sources give these answers. */
async function offered(
  input: string,
  rows: unknown[] | typeof down,
  map: Parameters<typeof fx.photonAnswer>,
) {
  const { suggest, sent } = setup(
    byHost({
      'geocoding-api': typeof rows === 'function' ? rows : { results: rows },
      photon: fx.photonAnswer(...map),
    }),
  );
  const found = await suggest(input);
  return { found, sent, lines: found.map((s) => `${s.primaryText} — ${s.secondaryText}`) };
}

beforeEach(fakeClock);

describe('destinations', () => {
  it('come from the city table and the map at once', async () => {
    const { suggest, sent } = setup(
      byHost({ 'geocoding-api.open-meteo.com/v1/search': fx.openMeteoRome, photon: fx.photonAnswer() }),
    );
    const [first] = await suggest('Rome');
    expect(first).toEqual({
      provider: 'osm',
      placeId: 'osm:geonames/3169070',
      primaryText: 'Rome',
      secondaryText: 'Lazio, Italy',
      types: ['locality'],
      location: { lat: 41.89193, lng: 12.51133 },
      countryCode: 'IT',
    });
    expect(hosts(sent).toSorted()).toEqual(['geocoding-api.open-meteo.com', 'photon.komoot.io']);
    const [table, map] = sent.map(({ url }) => url).toSorted((a, b) => a.host.localeCompare(b.host));
    // the same request as when the destination is looked up for a plan
    expect(table?.search).toBe('?name=Rome&count=20&language=en&format=json');
    expect(map?.searchParams.getAll('osm_tag')).toEqual(
      expect.arrayContaining(['place:state', 'place:city', 'boundary:administrative', 'water:lake']),
    );
  });

  it('use the commercial host and key without putting the key in the cache key', async () => {
    const { suggest, sent } = setup(() => fx.openMeteoRome, { openMeteoApiKey: 'meteo-key' });
    await suggest('Ro');
    expect(sent[0]?.url.host).toBe('customer-geocoding-api.open-meteo.com');
    expect(sent[0]?.url.searchParams.get('apikey')).toBe('meteo-key');
  });

  describe('are in the order in which people mean them', () => {
    it('puts a lake, a coast or a region before the hamlets of its name', async () => {
      const lake = onMap('Lake Como', ['water', 'lake'], [46, 9.26], { state: 'Lombardy' });
      const village = onMap('Lake Como', ['place', 'village'], [40.2, -74], {
        state: 'New Jersey',
        country: 'United States',
        countrycode: 'US',
      });
      const hamlet = row('Lake Como', 0, [29.5, -81.6], { admin1: 'Florida', country: 'United States' });
      const { lines } = await offered('Lake Como', [hamlet], [lake, village]);
      expect(lines).toEqual([
        'Lake Como — Lombardy, Italy',
        'Lake Como — New Jersey, United States',
        'Lake Como — Florida, United States',
      ]);
    });

    it('puts a city before the hamlets whose whole name was typed', async () => {
      const rows = [row('Kyo', 0, [-12, 44]), row('Kyo', 900, [7, 8]), row('Kyoto', 1_459_640, [35, 135.75])];
      const { lines } = await offered('kyo', rows, []);
      expect(lines[0]).toBe('Kyoto — Province, Somewhere');
    });

    it('knows a city by its local name, which only the map tells', async () => {
      const rome = onMap('Rome', ['place', 'city'], [41.89, 12.48], { state: 'Lazio' });
      const namesake = onMap('Roma', ['place', 'town'], [26.4, -99], {
        state: 'Texas',
        country: 'United States',
      });
      const { lines } = await offered('roma', [row('Roma', 3_000, [47.8, 26.6])], [rome, namesake]);
      expect(lines).toEqual([
        'Rome — Lazio, Italy',
        'Roma — Texas, United States',
        'Roma — Province, Somewhere',
      ]);
    });

    it('goes by what the map puts first among places alike', async () => {
      const queenstown = (at: At, state: string) => onMap('Queenstown', ['place', 'town'], at, { state });
      const rows = [row('Queenstown', 105_309, [-31.9, 26.9]), row('Queenstown', 15_800, [-45, 168.7])];
      const map = [queenstown([-45.03, 168.66], 'Otago'), queenstown([-42.1, 145.6], 'Tasmania')];
      const { lines } = await offered('Queenstown', rows, map);
      expect(lines[0]).toBe('Queenstown — Otago, Italy');
      expect(lines).toHaveLength(3);
    });

    it('offers a sight only for its whole name', async () => {
      const site = onMap('Machu Picchu', ['tourism', 'attraction'], [-13.16, -72.54], { country: 'Peru' });
      const base = row('Machu Picchu', 0, [-62, -58.5], {
        country: undefined,
        country_code: 'AQ',
        admin1: undefined,
      });
      await expect(offered('machu picchu', [base], [site])).resolves.toMatchObject({
        lines: ['Machu Picchu — Peru', 'Machu Picchu — Antarctica'],
      });
      await expect(offered('machu', [], [site])).resolves.toMatchObject({ lines: [] });
    });

    it('leaves out what is only guessed', async () => {
      const lakes = ['Lake Como', 'Parklands (COM)', 'Lakes Entrance', 'Lake Leonard', 'Upper Lake Comfort'];
      const map = lakes.map((name, i) => onMap(name, ['water', 'lake'], [i * 10, 10]));
      const { found } = await offered('lake com', [], map);
      expect(found.map((s) => s.primaryText)).toEqual([
        'Lake Como',
        'Parklands (COM)',
        'Lakes Entrance',
        'Upper Lake Comfort',
      ]);
      const towns = [row('Moscow', 10_381_222, [55.75, 37.6]), row('Mosely', 9_000, [1, 1])];
      await expect(offered('Moskva', towns, [])).resolves.toMatchObject({
        lines: ['Moscow — Province, Somewhere'],
      });
    });

    it('leaves out airports, dams and graveyards', async () => {
      const rows = ['AIRP', 'DAM', 'CMTY'].map((code, i) =>
        row(`Garda ${code}`, 0, [i, i], { feature_code: code }),
      );
      const { lines } = await offered('Garda', [...rows, row('Garda', 3_500, [45.6, 10.7])], []);
      expect(lines).toEqual(['Garda — Province, Somewhere']);
    });
  });

  describe('are offered once', () => {
    const province = (more = {}) =>
      onMap('Mendoza', ['place', 'state'], [-34.6, -68.7], {
        country: 'Argentina',
        countrycode: 'AR',
        // west, north, east, south
        extent: [-70.6, -32, -66.5, -37.6],
        ...more,
      });
    const argentine = { admin1: 'Mendoza', country: 'Argentina', country_code: 'AR' };

    it('as the town that an area is named after', async () => {
      const { found } = await offered(
        'Mendoza',
        [row('Mendoza', 114_893, [-32.89, -68.84], argentine)],
        [province()],
      );
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({
        primaryText: 'Mendoza',
        secondaryText: 'Argentina',
        location: { lat: -32.89, lng: -68.84 },
      });
    });

    it('as the area when only a hamlet in it has its name', async () => {
      const { found } = await offered('Mendoza', [row('Mendoza', 0, [-33, -68], argentine)], [province()]);
      expect(found.map((s) => s.location)).toEqual([{ lat: -34.6, lng: -68.7 }]);
    });

    it('with the town before the area that is named after it', async () => {
      const peru = { country: 'Peru', countrycode: 'PE' };
      const cusco = row('Cusco', 428_450, [-13.53, -71.97], { admin1: 'Cusco', country: 'Peru' });
      const map = [
        onMap('Department of Cusco', ['place', 'state'], [-12.5, -72.5], {
          ...peru,
          extent: [-74, -11, -70.3, -15.5],
        }),
        // the same trip as Cusco
        onMap('Province of Cusco', ['place', 'region'], [-13.55, -71.99], peru),
        // the same town as in the table
        onMap('Cuzco', ['place', 'city'], [-13.52, -71.98], peru),
      ];
      await expect(offered('cusco', [cusco], map)).resolves.toMatchObject({
        lines: ['Cusco — Peru', 'Department of Cusco — Peru'],
      });
    });

    it('with the area first when all of its name was typed', async () => {
      const prefecture = onMap('Kyoto Prefecture', ['place', 'province'], [35.24, 135.45], {
        country: 'Japan',
        extent: [134.8, 35.8, 136.1, 34.7],
      });
      const city = onMap('Kyoto', ['place', 'city'], [35.01, 135.77], {
        state: 'Kyoto Prefecture',
        country: 'Japan',
      });
      const both = ['Kyoto Prefecture — Japan', 'Kyoto — Kyoto Prefecture, Japan'];
      await expect(offered('Kyoto Prefecture', [], [prefecture, city])).resolves.toMatchObject({
        lines: both,
      });
      await expect(offered('京都', [], [prefecture, city])).resolves.toMatchObject({
        lines: both.toReversed(),
      });
    });

    it('as the island or the country rather than its capital', async () => {
      const island = onMap('Rhodes', ['place', 'island'], [36.2, 27.96], {
        extent: [27.7, 36.5, 28.3, 35.8],
      });
      const { found } = await offered('Rhodes', [row('Rhodes', 56_128, [36.44, 28.22])], [island]);
      expect(found.map((s) => s.location)).toEqual([{ lat: 36.2, lng: 27.96 }]);
      const port = onMap('Rhodes', ['place', 'city'], [36.44, 28.22]);
      const swapped = await offered('Rhodes', [], [port, island]);
      expect(swapped.found.map((s) => s.location)).toEqual([{ lat: 36.2, lng: 27.96 }]);

      const country = onMap('Luxembourg', ['place', 'country'], [49.8, 6.1], {
        country: 'Luxembourg',
        extent: [5.7, 50.2, 6.5, 49.4],
      });
      const capital = row('Luxembourg', 76_684, [49.6, 6.13], { country: 'Luxembourg' });
      await expect(offered('Luxembourg', [capital], [country])).resolves.toMatchObject({
        lines: ['Luxembourg — Country'],
      });
    });

    it('also where an area lies across the date line', async () => {
      const area = onMap('Chukotka', ['place', 'state'], [66, 172], { extent: [157.8, 71.6, -169.1, 61.8] });
      const elsewhere = row('Chukotka', 20_000, [66.2, 100], { admin1: 'Another one' });
      const rows = [row('Chukotka', 20_000, [66.2, -170]), elsewhere];
      const { found } = await offered('Chukotka', rows, [area]);
      expect(found.map((s) => s.location?.lng)).toEqual([-170, 100]);
    });
  });

  it('say where they are', async () => {
    const rows = [
      row('San Juan', 418_140, [18.47, -66.1], {
        admin1: 'San Juan',
        country: undefined,
        country_code: 'PR',
      }),
      row('Georgia', 3_700_000, [42, 43.5], {
        feature_code: 'PCLI',
        admin1: undefined,
        country: 'Georgia',
        country_code: 'GE',
      }),
      row('Singapore', 5_638_700, [1.29, 103.85], { admin1: undefined, country: 'Singapore' }),
    ];
    const { lines } = await offered('sa', rows, []);
    expect(lines.toSorted()).toEqual([
      'Georgia — Country',
      'San Juan — Puerto Rico',
      'Singapore — Singapore',
    ]);
  });

  it('are where the words after a comma say', async () => {
    const texas = { admin1: 'Texas', country: 'United States', country_code: 'US' };
    const rows = [row('Paris', 2_138_551, [48.85, 2.35]), row('Paris', 24_171, [33.66, -95.55], texas)];
    const { lines, sent } = await offered('Paris, Tex', rows, []);
    expect(lines).toEqual(['Paris — Texas, United States']);
    const asked = sent.map(({ url }) => url.searchParams.get('name') ?? url.searchParams.get('q'));
    expect(asked.toSorted()).toEqual(['Paris', 'Paris, Tex']);
    await expect(offered('Paris, US', rows, [])).resolves.toMatchObject({ lines });
    await expect(offered(', Texas', rows, [])).resolves.toMatchObject({ lines: [] });
  });

  it('are asked of the map from the third letter on, or the second character', async () => {
    const { suggest, sent } = setup(byHost({ 'geocoding-api': { results: [] }, photon: fx.photonAnswer() }));
    await suggest('Ky');
    expect(hosts(sent)).toEqual(['geocoding-api.open-meteo.com']);
    await suggest('京都');
    expect(hosts(sent.slice(1)).toSorted()).toEqual(['geocoding-api.open-meteo.com', 'photon.komoot.io']);
  });

  describe('come from one source while the other one', () => {
    const siena = row('Siena', 53_943, [43.32, 11.33]);
    const florence = onMap('Florence', ['place', 'city'], [43.77, 11.26], { state: 'Tuscany' });

    it('is slow', async () => {
      const { suggest } = setup(byHost({ 'geocoding-api': { results: [siena] }, photon: never }));
      const started = Date.now();
      await expect(suggest('Siena')).resolves.toHaveLength(1);
      expect(Date.now() - started).toBeLessThan(3_000);
    });

    it('is down', async () => {
      await expect(offered('Florence', down, [florence])).resolves.toMatchObject({
        lines: ['Florence — Tuscany, Italy'],
      });
      const { suggest } = setup(byHost({ 'geocoding-api': { results: [siena] }, photon: down }));
      await expect(suggest('Siena')).resolves.toHaveLength(1);
    });

    it('but not without any', async () => {
      const { suggest } = setup(down);
      await expect(suggest('Florence')).rejects.toMatchObject({ code: 'upstream_error' });
      // nobody can say that there is nothing of this name
      await expect(offered('Florence', down, [])).rejects.toMatchObject({ code: 'upstream_error' });
    });
  });
});
