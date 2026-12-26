import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../../types.ts';
import { createGeocodingProvider } from '../geocoding/index.ts';
import * as google from './__fixtures__/google.ts';
import { colosseum, nominatimPantheon, openMeteoRome, photonAnswer } from './__fixtures__/open.ts';
import { createPlacesProvider } from './index.ts';
import { fakeClock, settle, testContext } from './testkit.ts';

const KEYS = { googleMapsServerKey: 'server', googleMapsBrowserKey: 'browser' };

function setup(env: Partial<Env>) {
  const { ctx, sent } = testContext(env, ({ url }) => {
    if (url.host === 'photon.komoot.io') return photonAnswer(colosseum);
    if (url.host === 'nominatim.openstreetmap.org') return [nominatimPantheon];
    if (url.host === 'geocoding-api.open-meteo.com') return openMeteoRome;
    if (url.pathname === '/v1/places:searchText') return google.searchIds;
    if (url.pathname === '/v1/places:autocomplete') return google.autocompleteAnswer;
    return { id: google.COLOSSEUM_ID, location: { latitude: 41.89, longitude: 12.49 } };
  });
  return { ctx, sent, places: createPlacesProvider(ctx) };
}

beforeEach(fakeClock);

describe('createPlacesProvider', () => {
  it.each([
    ['mock mode', { mock: true, ...KEYS }, 'mock', 'full', 'mock'],
    ['no keys', {}, 'osm', 'full', 'osm'],
    ['a server key only', { googleMapsServerKey: 'server' }, 'osm', 'full', 'osm'],
    ['EEA', { ...KEYS, googleMapsEea: true }, 'google', 'reference', 'osm'],
    [
      'EEA with autocomplete on',
      { ...KEYS, googleMapsEea: true, googlePlacesAutocomplete: 'on' as const },
      'google',
      'reference',
      'google',
    ],
    ['outside the EEA', { ...KEYS, googleMapsEea: false }, 'google', 'full', 'google'],
    [
      'outside the EEA with autocomplete off',
      { ...KEYS, googleMapsEea: false, googlePlacesAutocomplete: 'off' as const },
      'google',
      'full',
      'osm',
    ],
  ])('selects for %s', (_name, env, id, content, autocomplete) => {
    const { places } = setup(env);
    expect([places.id, places.content, places.autocompleteProviderId ?? places.id]).toEqual([
      id,
      content,
      autocomplete,
    ]);
  });

  it('sends suggestions to the provider it names', async () => {
    const eea = setup({ ...KEYS, googleMapsEea: true });
    const open = await settle(eea.places.autocomplete({ input: 'Colo', kind: 'place' }));
    expect(open[0]?.provider).toBe('osm');
    expect(eea.sent.map((r) => r.url.host)).toEqual(['photon.komoot.io']);
    expect(eea.places.attributions()).toEqual(['Google Maps']);

    const elsewhere = setup({ ...KEYS, googleMapsEea: false });
    const own = await settle(elsewhere.places.autocomplete({ input: 'Rom', kind: 'place' }));
    expect(own[0]?.provider).toBe('google');
    expect(elsewhere.sent.map((r) => r.url.host)).toEqual(['places.googleapis.com']);
  });

  // Google's words may not be stored, and these two names end up in the trip and the profile
  it('asks open data for names that will be kept, whatever answers the rest', async () => {
    const { places, sent } = setup({ ...KEYS, googleMapsEea: false });
    const stay = await settle(places.autocomplete({ input: 'Colo', kind: 'place', keepName: true }));
    expect(stay[0]?.provider).toBe('osm');
    await settle(places.autocomplete({ input: 'Rom', kind: 'destination' }));
    expect(sent.map((r) => r.url.host).toSorted()).toEqual([
      'geocoding-api.open-meteo.com',
      'photon.komoot.io',
      'photon.komoot.io',
    ]);
  });

  it('lets OpenStreetMap answer its own ids in Google mode', async () => {
    const { places, sent } = setup(KEYS);
    await expect(settle(places.getDetails('osm:way/60000'))).resolves.toMatchObject({ provider: 'osm' });
    await expect(settle(places.getDetails(google.COLOSSEUM_ID))).resolves.toMatchObject({
      provider: 'google',
    });
    expect(sent.map((r) => r.url.host)).toEqual(['nominatim.openstreetmap.org', 'places.googleapis.com']);
  });

  it('does not ask anyone about a Google id without Google', async () => {
    const { places, sent } = setup({});
    await expect(settle(places.getDetails(google.COLOSSEUM_ID))).resolves.toBeNull();
    expect(sent).toHaveLength(0);
  });

  it('picks the geocoder by mode', () => {
    expect(createGeocodingProvider(testContext({ mock: true }, () => undefined).ctx).id).toBe('mock');
    expect(createGeocodingProvider(testContext({}, () => undefined).ctx).id).toBe('open');
  });
});
