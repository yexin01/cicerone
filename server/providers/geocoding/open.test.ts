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
      'https://geocoding-api.open-meteo.com/v1/search?name=Rome&count=5&language=it&format=json',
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
      const { geocoding, sent } = setup(byHost({ 'geocoding-api': fx.openMeteoRome }));
      const results = await settle(geocoding.geocode({ query, limit: 1 }));
      expect(results.map((r) => r.countryCode)).toEqual(['US']);
      expect(sent[0]?.url.searchParams.get('name')).toBe('Rome');
      expect(sent[0]?.url.searchParams.get('count')).toBe('20');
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
      'photon.komoot.io',
      'nominatim.openstreetmap.org',
    ]);
  });

  it('looks a country up on the map, not in the city table', async () => {
    const japan = fx.photonFeature(138.25, 36.2, {
      osm_type: 'R',
      osm_id: 382313,
      osm_key: 'place',
      osm_value: 'country',
      name: 'Japan',
      countrycode: 'JP',
      type: 'country',
      extent: [122.7, 45.7, 154.2, 20.2],
    });
    const { geocoding, sent } = setup(byHost({ photon: fx.photonAnswer(japan) }));
    const [found] = await settle(geocoding.geocode({ query: 'Japan', limit: 1 }));
    expect(sent.map((r) => r.url.href)).toEqual(['https://photon.komoot.io/api?q=Japan&limit=4&lang=en']);
    expect(found).toMatchObject({
      kind: 'country',
      countryCode: 'JP',
      boundingBox: { south: 20.2, west: 122.7, north: 45.7, east: 154.2 },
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

  const hamlet = {
    results: [
      {
        id: 1,
        name: 'Bali',
        latitude: 35.4,
        longitude: 24.8,
        feature_code: 'PPL',
        country_code: 'GR',
        population: 2900,
      },
    ],
  };

  it('prefers an island on the map to a village of the same name', async () => {
    const island = fx.photonFeature(115.19, -8.41, {
      osm_type: 'R',
      osm_id: 1615621,
      osm_key: 'place',
      osm_value: 'island',
      name: 'Bali',
      countrycode: 'ID',
    });
    const { geocoding } = setup(byHost({ 'geocoding-api': hamlet, photon: fx.photonAnswer(island) }));
    await expect(settle(geocoding.geocode({ query: 'Bali', limit: 1 }))).resolves.toMatchObject([
      { kind: 'region', countryCode: 'ID' },
    ]);
  });

  it('keeps the village when the map has nothing bigger', async () => {
    const shop = fx.photonFeature(1, 2, {
      osm_type: 'N',
      osm_id: 3,
      osm_key: 'shop',
      osm_value: 'gift',
      name: 'Bali',
    });
    const { geocoding, sent } = setup(byHost({ 'geocoding-api': hamlet, photon: fx.photonAnswer(shop) }));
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
