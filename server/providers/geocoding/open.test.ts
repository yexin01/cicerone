import { beforeEach, describe, expect, it } from 'vitest';
import * as fx from '../places/__fixtures__/open.ts';
import { fakeClock, settle, testContext, type Responder } from '../places/testkit.ts';
import { createOpenGeocoding } from './open.ts';

function setup(respond: Responder) {
  const { ctx, sent } = testContext({}, respond);
  return { sent, geocoding: createOpenGeocoding(ctx) };
}

const byHost =
  (answers: Record<string, unknown>): Responder =>
  ({ url }) => {
    const answer = answers[url.host.split('.')[0] ?? ''];
    return typeof answer === 'function' ? (answer as () => Response)() : answer;
  };
const down = () => new Response('down', { status: 500 });
const usRome = fx.openMeteoRome.results[1];

beforeEach(fakeClock);

describe('geocode', () => {
  it('answers a city from the city table', async () => {
    const { geocoding, sent } = setup(byHost({ 'geocoding-api': fx.openMeteoRome }));
    const [first, second] = await settle(geocoding.geocode({ query: 'Rome', languageCode: 'it' }));
    expect(sent.map((r) => r.url.href)).toEqual([
      'https://geocoding-api.open-meteo.com/v1/search?name=Rome&count=20&language=it&format=json',
    ]);
    expect(first).toEqual({
      name: 'Rome',
      displayName: 'Rome, Lazio, Italy',
      location: { lat: 41.89193, lng: 12.51133 },
      countryCode: 'IT',
      kind: 'city',
      placeRef: { provider: 'osm', id: 'osm:geonames/3169070' },
    });
    expect(second?.countryCode).toBe('US');
  });

  it.each(['Rome, New York', 'Rome, US', 'Rome, USA', 'Rome, New York, United States'])(
    'picks the namesake that %j means',
    async (query) => {
      const { geocoding, sent } = setup(byHost({ 'geocoding-api': fx.openMeteoRome, nominatim: [] }));
      const results = await settle(geocoding.geocode({ query, limit: 1 }));
      expect(results.map((r) => r.countryCode)).toEqual(['US']);
      expect(sent[0]?.url.searchParams.get('name')).toBe('Rome');
      // the map is asked whether something better known has that name
      expect(sent[1]?.url.searchParams.get('q')).toBe(query);
    },
  );

  it('prefers results near the given position', async () => {
    const { geocoding } = setup(byHost({ 'geocoding-api': fx.openMeteoRome }));
    const results = await settle(geocoding.geocode({ query: 'Rome', near: { lat: 43, lng: -75 } }));
    expect(results[0]?.location).toEqual({ lat: usRome?.latitude, lng: usRome?.longitude });
  });

  it('never hands back a city from the wrong country', async () => {
    const { geocoding, sent } = setup(
      byHost({ 'geocoding-api': fx.openMeteoRome, photon: fx.photonAnswer(fx.romeCity), nominatim: [] }),
    );
    await expect(settle(geocoding.geocode({ query: 'Rome, France' }))).resolves.toEqual([]);
    expect(sent.map((r) => r.url.host)).toEqual([
      'geocoding-api.open-meteo.com',
      'nominatim.openstreetmap.org',
      'photon.komoot.io',
    ]);
  });

  /** An entry of the city table. */
  const town = (
    name: string,
    country_code: string,
    population: number,
    at: [number, number],
    code = 'PPL',
  ) => ({
    id: population + 1,
    name,
    latitude: at[0],
    longitude: at[1],
    feature_code: code,
    country_code,
    population,
  });
  /** An answer of Nominatim; `names` are its name in further languages. */
  const onMap = (
    name: string,
    country_code: string,
    [category, type, addresstype = type]: [string, string, string?],
    at: [number, number],
    names: Record<string, string> = {},
  ) => ({
    osm_type: 'relation',
    osm_id: Math.round(Math.abs(at[0]) * 1000) + 1,
    lat: String(at[0]),
    lon: String(at[1]),
    category,
    type,
    addresstype,
    name,
    address: { country_code },
    namedetails: { name, ...names },
    boundingbox: [at[0] - 1, at[0] + 1, at[1] - 1, at[1] + 1].map(String),
  });
  const vermont = town('Georgia', 'US', 4500, [44.73, -73.12]);
  const georgiaState = onMap('Georgia', 'us', ['boundary', 'administrative', 'state'], [32.33, -83.11]);

  it.each<[string, string, unknown[], unknown[], object]>([
    [
      'the state, not a village in Vermont',
      'Georgia, USA',
      [vermont],
      [georgiaState],
      { kind: 'region', location: { lat: 32.33 }, boundingBox: { south: 31.33 } },
    ],
    [
      'the country before the state',
      'Georgia',
      [],
      [
        georgiaState,
        onMap('საქართველო', 'ge', ['boundary', 'administrative', 'country'], [42, 43.5], {
          'name:en': 'Georgia',
        }),
      ],
      { kind: 'country', countryCode: 'GE' },
    ],
    [
      'the lake, not a town in New Jersey',
      'Lake Como',
      [town('Lake Como', 'US', 1700, [40.17, -74.03])],
      [
        onMap('Lago di Como', 'it', ['natural', 'water'], [46.02, 9.26], { 'name:en': 'Lake Como' }),
        onMap('Lake Como', 'us', ['boundary', 'administrative', 'town'], [40.17, -74.03]),
      ],
      { countryCode: 'IT' },
    ],
    [
      'the island, not a town of 70,000 in Cameroon',
      'Bali',
      [town('Bali', 'CM', 72_606, [5.89, 10.01])],
      [onMap('Bali', 'id', ['boundary', 'administrative', 'state'], [-8.23, 115.12])],
      { kind: 'region', countryCode: 'ID' },
    ],
    [
      'the better known of two large cities',
      'Valencia',
      [town('Valencia', 'VE', 1_619_470, [10.16, -68]), town('Valencia', 'ES', 792_492, [39.47, -0.38])],
      [
        onMap('València', 'es', ['boundary', 'administrative', 'city'], [39.47, -0.38], {
          'name:es': 'Valencia',
        }),
      ],
      { kind: 'city', countryCode: 'ES' },
    ],
    [
      'the city by its local name, not a small town in Texas',
      'Roma',
      [town('Rome', 'IT', 2_318_895, [41.89, 12.51], 'PPLC'), town('Roma', 'US', 11_490, [26.41, -99.02])],
      [onMap('Roma', 'it', ['boundary', 'administrative', 'city'], [41.89, 12.48], { 'name:en': 'Rome' })],
      { name: 'Rome', countryCode: 'IT' },
    ],
    [
      'a city by a name that only the table knows',
      'Saigon',
      [town('Ho Chi Minh City', 'VN', 8_993_082, [10.82, 106.63])],
      [
        onMap('Thành phố Hồ Chí Minh', 'vn', ['boundary', 'administrative', 'city'], [10.78, 106.7], {
          'name:en': 'Ho Chi Minh City',
        }),
        onMap('Saigon', 'us', ['place', 'hamlet'], [30, -90]),
      ],
      { name: 'Ho Chi Minh City', countryCode: 'VN' },
    ],
    [
      'a park by a part of its name',
      'Zion',
      [town('Zion', 'US', 24_400, [42.45, -87.83])],
      [onMap('Zion National Park', 'us', ['boundary', 'national_park'], [37.3, -113.03])],
      { name: 'Zion National Park' },
    ],
  ])('finds %s', async (_case, query, results, places, expected) => {
    const { geocoding, sent } = setup(byHost({ 'geocoding-api': { results }, nominatim: places }));
    const [found] = await settle(geocoding.geocode({ query, limit: 1 }));
    expect(found).toMatchObject(expected);
    expect(sent.some((r) => r.url.host.startsWith('photon'))).toBe(false);
  });

  it.each([
    [
      'Paris',
      [town('Paris', 'FR', 2_138_551, [48.85, 2.35], 'PPLC'), town('Paris', 'US', 24_782, [33.66, -95.56])],
    ],
    ['Siena, IT', [town('Siena', 'IT', 53_943, [43.32, 11.33])]],
    ['Bern', [town('Bern', 'CH', 121_631, [46.95, 7.45], 'PPLC')]],
  ])('does not trouble the map about %s', async (query, results) => {
    const { geocoding, sent } = setup(byHost({ 'geocoding-api': { results } }));
    await expect(settle(geocoding.geocode({ query, limit: 1 }))).resolves.toMatchObject([{ kind: 'city' }]);
    expect(sent).toHaveLength(1);
  });

  it('takes a longer name from the table only when there is no other', async () => {
    const bathinda = town('Bathinda', 'IN', 285_788, [30.21, 74.95]);
    const bath = town('Bath', 'GB', 94_782, [51.38, -2.36]);
    const answer = (...results: unknown[]) => {
      const { geocoding } = setup(byHost({ 'geocoding-api': { results }, nominatim: [] }));
      return settle(geocoding.geocode({ query: 'Bath', limit: 1 }));
    };
    await expect(answer(bathinda, bath)).resolves.toMatchObject([{ name: 'Bath' }]);
    await expect(answer(bathinda)).resolves.toMatchObject([{ name: 'Bathinda' }]);
  });

  it('makes do with the city table and Photon while Nominatim is down', async () => {
    const answer = async (query: string, results: unknown[], ...places: unknown[]) => {
      const { geocoding } = setup(
        byHost({ 'geocoding-api': { results }, nominatim: down, photon: fx.photonAnswer(...places) }),
      );
      return (await settle(geocoding.geocode({ query, limit: 1 })))[0];
    };
    const roma = [
      town('Rome', 'IT', 2_318_895, [41.89, 12.51], 'PPLC'),
      town('Roma', 'US', 11_490, [26.41, -99]),
    ];
    expect(await answer('Roma', roma, fx.romeCity)).toMatchObject({ countryCode: 'IT' });
    // an island is more than the spot in its middle
    expect(await answer('Sicily', [town('Sicily', 'IT', 0, [37.5, 14], 'ISL')])).toMatchObject({
      kind: 'region',
    });

    const village = [town('Bali', 'GR', 2900, [35.4, 24.8])];
    const photon = (osm_key: string, osm_value: string) =>
      fx.photonFeature(115.19, -8.41, {
        osm_type: 'R',
        osm_id: 1,
        osm_key,
        osm_value,
        name: 'Bali',
        countrycode: 'ID',
      });
    expect(await answer('Bali', village, photon('place', 'island'))).toMatchObject({
      kind: 'region',
      countryCode: 'ID',
    });
    expect(await answer('Bali', village, photon('shop', 'gift'))).toMatchObject({
      kind: 'city',
      countryCode: 'GR',
    });
    const japan = {
      osm_type: 'R' as const,
      osm_id: 382313,
      osm_key: 'place',
      osm_value: 'country',
      name: 'Japan',
    };
    expect(
      await answer('Japan', [], fx.photonFeature(138.25, 36.2, { ...japan, type: 'country' })),
    ).toMatchObject({
      kind: 'country',
    });
  });

  it('gives a territory its own country code, whichever map finds it', async () => {
    const tahiti = fx.photonFeature(-149.46, -17.65, {
      osm_type: 'R',
      osm_id: 6063103,
      osm_key: 'place',
      osm_value: 'island',
      name: 'Tahiti',
      state: 'French Polynesia',
      country: 'France',
      countrycode: 'FR',
      type: 'other',
    });
    const lantau = {
      osm_type: 'relation',
      osm_id: 3676783,
      lat: '22.2674',
      lon: '113.9425',
      category: 'place',
      type: 'island',
      addresstype: 'island',
      name: 'Lantau Island',
      address: { island: 'Lantau Island', state: 'Hong Kong', country: 'China', country_code: 'cn' },
    };
    const onPhoton = setup(byHost({ 'geocoding-api': {}, photon: fx.photonAnswer(tahiti) }));
    const onNominatim = setup(
      byHost({ 'geocoding-api': {}, photon: fx.photonAnswer(), nominatim: [lantau] }),
    );

    const [pacific] = await settle(onPhoton.geocoding.geocode({ query: 'Tahiti, French Polynesia' }));
    expect(pacific).toMatchObject({ name: 'Tahiti', countryCode: 'PF' });
    const [asia] = await settle(onNominatim.geocoding.geocode({ query: 'Lantau Island' }));
    expect(asia).toMatchObject({ name: 'Lantau Island', countryCode: 'HK' });
  });

  it('keeps the village when the map has only a shop of that name', async () => {
    const { geocoding, sent } = setup(
      byHost({
        'geocoding-api': { results: [town('Bali', 'GR', 2900, [35.4, 24.8])] },
        nominatim: [onMap('Bali', 'es', ['shop', 'gift'], [40, -3])],
      }),
    );
    await expect(settle(geocoding.geocode({ query: 'Bali' }))).resolves.toMatchObject([
      { kind: 'city', countryCode: 'GR' },
    ]);
    expect(sent).toHaveLength(2);
  });

  it('does not take a result without a country for one in the named country', async () => {
    const stray = fx.photonFeature(1, 2, { osm_type: 'N', osm_id: 3, name: 'Colosseum', city: 'Elsewhere' });
    const { geocoding } = setup(
      byHost({ 'geocoding-api': {}, photon: fx.photonAnswer(stray), nominatim: [] }),
    );
    await expect(settle(geocoding.geocode({ query: 'Colosseum, Italy' }))).resolves.toEqual([]);
  });

  it('finds a sight on the map and reads its kind', async () => {
    const { geocoding, sent } = setup(byHost({ photon: fx.photonAnswer(fx.colosseum) }));
    const [found] = await settle(geocoding.geocode({ query: 'Colosseum, Rome' }));
    // four words or fewer and no sight word: the city table is tried first
    expect(sent[0]?.url.host).toBe('geocoding-api.open-meteo.com');
    expect(found).toMatchObject({
      name: 'Colosseum',
      displayName: 'Colosseum, Piazza del Colosseo 1, Rome, Lazio, Italy',
      postcode: '00184',
      kind: 'poi',
      placeRef: { provider: 'osm', id: 'osm:relation/1834818' },
    });
  });

  it('asks Nominatim when Photon has nothing in the named area', async () => {
    const { geocoding, sent } = setup(
      byHost({
        photon: fx.photonAnswer(fx.colosseumElsewhere),
        nominatim: [fx.nominatimPantheon],
      }),
    );
    const results = await settle(geocoding.geocode({ query: 'Pantheon square, Roma' }));
    expect(sent.map((r) => r.url.host)).toEqual(['photon.komoot.io', 'nominatim.openstreetmap.org']);
    expect(Object.fromEntries(sent[1]?.url.searchParams ?? [])).toMatchObject({
      q: 'Pantheon square, Roma',
      format: 'jsonv2',
      limit: '5',
      'accept-language': 'en',
    });
    expect(results).toMatchObject([{ name: 'Pantheon', countryCode: 'IT' }]);
  });

  it('uses the next service when one is down, and fails only when none answered', async () => {
    const lame = setup(byHost({ 'geocoding-api': down, photon: fx.photonAnswer(fx.romeCity) }));
    await expect(settle(lame.geocoding.geocode({ query: 'Rome' }))).resolves.toMatchObject([
      { kind: 'city' },
    ]);

    const dead = setup(byHost({ 'geocoding-api': down, photon: down, nominatim: down }));
    await expect(settle(dead.geocoding.geocode({ query: 'Rome' }))).rejects.toMatchObject({
      code: 'upstream_error',
    });
  });

  it('asks nothing about an empty query', async () => {
    const { geocoding, sent } = setup(() => undefined);
    await expect(geocoding.geocode({ query: ' , ' })).resolves.toEqual([]);
    expect(sent).toHaveLength(0);
  });
});

describe('reverse', () => {
  it('names a position through Photon', async () => {
    const { geocoding, sent } = setup(byHost({ photon: fx.photonAnswer(fx.colosseum) }));
    await expect(settle(geocoding.reverse({ location: { lat: 41.89, lng: 12.49 } }))).resolves.toMatchObject({
      name: 'Colosseum',
    });
    expect(sent[0]?.url.href).toBe('https://photon.komoot.io/reverse?lat=41.89&lon=12.49&lang=en');
  });

  it('answers null over open sea', async () => {
    const { geocoding } = setup(byHost({ photon: fx.photonAnswer() }));
    await expect(settle(geocoding.reverse({ location: { lat: 0, lng: -30 } }))).resolves.toBeNull();
  });
});

describe('timeZone', () => {
  it('works offline', async () => {
    const { geocoding, sent } = setup(() => undefined);
    await expect(geocoding.timeZone({ lat: 41.9, lng: 12.5 })).resolves.toBe('Europe/Rome');
    await expect(geocoding.timeZone({ lat: 35.7, lng: 139.7 })).resolves.toBe('Asia/Tokyo');
    await expect(geocoding.timeZone({ lat: 0, lng: -30 })).resolves.toBeTruthy();
    await expect(geocoding.timeZone({ lat: 999, lng: 0 })).resolves.toBeNull();
    expect(sent).toHaveLength(0);
  });
});
