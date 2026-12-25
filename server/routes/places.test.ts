/** The places routes over each live provider, with the network replaced by fixtures. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS } from '../../shared/api.ts';
import { createApp } from '../app.ts';
import * as google from '../providers/places/__fixtures__/google.ts';
import * as open from '../providers/places/__fixtures__/open.ts';
import { fakeClock, recordingFetch, settle, type Responder } from '../providers/places/testkit.ts';
import { createTestDeps } from '../testing.ts';
import type { Env, PlacesProvider } from '../types.ts';

const KEYS = { googleMapsServerKey: 'server-key', googleMapsBrowserKey: 'browser-key' };
const MODES: Record<'open' | 'reference' | 'full', Partial<Env>> = {
  open: {},
  reference: { ...KEYS, googleMapsEea: true },
  full: { ...KEYS, googleMapsEea: false },
};

const upstream: Responder = ({ url }) => {
  if (url.host === 'photon.komoot.io') return open.photonAnswer(open.colosseum);
  if (url.host === 'nominatim.openstreetmap.org') return [open.nominatimPantheon];
  if (url.host === 'overpass-api.de') return open.overpassElements();
  if (url.host === 'geocoding-api.open-meteo.com') return open.openMeteoRome;
  if (url.host === 'www.wikidata.org') return open.wikidataPantheon;
  if (url.host === 'en.wikipedia.org') return open.wikipediaPantheon;
  if (url.host === 'commons.wikimedia.org') return open.commonsPantheon;
  if (url.pathname === '/v1/places:searchText') return { places: [google.fullPlace] };
  if (url.pathname === '/v1/places:autocomplete') return google.autocompleteAnswer;
  if (url.pathname.endsWith('/media')) return google.photoMedia;
  if (url.host === 'places.googleapis.com') return google.fullPlace;
  return undefined;
};

function setup(mode: keyof typeof MODES, respond: Responder = upstream) {
  const { fetch, sent } = recordingFetch(respond);
  vi.stubGlobal('fetch', fetch);
  const deps = createTestDeps({ env: { mock: false, ...MODES[mode] } });
  const app = createApp(deps);
  const get = async (path: string, query: Record<string, string>) => {
    const res = await settle(
      Promise.resolve(app.request(`${path}?${new URLSearchParams(query).toString()}`)),
    );
    const text = await res.text();
    return {
      res,
      text,
      json: (text.startsWith('{') ? JSON.parse(text) : {}) as Record<string, never>,
    };
  };
  return { deps, sent, get };
}

beforeEach(fakeClock);

describe.each(['open', 'reference', 'full'] as const)('places routes, %s mode', (mode) => {
  const provider = mode === 'open' ? 'osm' : 'google';
  const id = mode === 'open' ? 'osm:way/60000' : google.COLOSSEUM_ID;

  it('searches, never to be cached', async () => {
    const { get } = setup(mode);
    const { res, json } = await get(API_PATHS.placesSearch, { q: 'Colosseum', limit: '5' });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(json).toMatchObject({ provider });
    expect(json.places).toHaveLength(1);
  });

  it('returns details under its own provider only', async () => {
    const { get } = setup(mode);
    const found = await get(API_PATHS.placesDetails, { id, provider, name: 'Our label' });
    expect(found.res.status).toBe(200);
    expect(found.res.headers.get('cache-control')).toBe('no-store');
    expect(found.json.place).toMatchObject({ provider, id });

    const other = await get(API_PATHS.placesDetails, { id, provider: 'mock' });
    expect(other.res.status).toBe(404);
    expect(other.res.headers.get('cache-control')).toBe('no-store');
  });

  it('suggests, naming who suggested', async () => {
    const { get } = setup(mode);
    const { res, json } = await get(API_PATHS.placesAutocomplete, { q: 'Rome', kind: 'place' });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(json.provider).toBe(mode === 'full' ? 'google' : 'osm');
    expect(json.suggestions).not.toHaveLength(0);
  });

  it('suggests names that will be saved from open data, whoever else is set up', async () => {
    const { get } = setup(mode);
    const saved: Record<string, string>[] = [{ kind: 'destination' }, { kind: 'place', keepName: 'true' }];
    for (const query of saved) {
      const { json } = await get(API_PATHS.placesAutocomplete, { q: 'Rome', ...query });
      expect(json.provider).toBe('osm');
    }
  });

  it(mode === 'full' ? 'redirects to the photo' : 'has no proxied photos', async () => {
    const { get } = setup(mode);
    const { res } = await get(API_PATHS.placesPhoto, {
      ref: `places/${google.COLOSSEUM_ID}/photos/AeXaMPLe_Photo-1`,
      w: '800',
    });
    expect(res.status).toBe(mode === 'full' ? 302 : 404);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('location')).toBe(mode === 'full' ? google.photoMedia.photoUri : null);
  });
});

describe('reference mode over HTTP', () => {
  it('sends no Google content to the browser', async () => {
    const { get } = setup('reference');
    const texts = [
      (await get(API_PATHS.placesSearch, { q: 'arena' })).text,
      (await get(API_PATHS.placesDetails, { id: google.COLOSSEUM_ID, name: 'Colosseum' })).text,
      (await get(API_PATHS.placesDetails, { id: google.COLOSSEUM_ID })).text,
    ];
    expect(texts.join()).not.toContain('SECRET');
    expect(texts[1]).toContain('"name":"Colosseum"');
  });
});

describe('ids of the other provider', () => {
  it('lets OpenStreetMap ids be hydrated in Google mode, but not Google ids without Google', async () => {
    const inGoogle = setup('full');
    const found = await inGoogle.get(API_PATHS.placesDetails, { id: 'osm:way/60000', provider: 'osm' });
    expect(found.json.place).toMatchObject({ provider: 'osm', name: 'Pantheon' });
    expect((await inGoogle.get(API_PATHS.placesDetails, { id: 'mock-1', provider: 'osm' })).res.status).toBe(
      404,
    );

    const inOpen = setup('open');
    const missing = await inOpen.get(API_PATHS.placesDetails, {
      id: google.COLOSSEUM_ID,
      provider: 'google',
    });
    expect(missing.res.status).toBe(404);
    expect(inOpen.sent).toHaveLength(0);
  });
});

describe('details query', () => {
  it('passes the session token on to close the session', async () => {
    const { get, sent } = setup('full');
    await get(API_PATHS.placesDetails, { id: google.COLOSSEUM_ID, session: 'token-1', lang: 'fr' });
    expect(sent[0]?.url.search).toBe('?languageCode=fr&sessionToken=token-1');
  });
});

describe('the planned visit date', () => {
  function detailsApp() {
    const getDetails = vi.fn<PlacesProvider['getDetails']>(() => Promise.resolve(null));
    const places = { ...setup('open').deps.places, getDetails };
    const app = createApp(createTestDeps({ env: { mock: false }, places }));
    const ask = (forDate: string) =>
      app.request(
        `${API_PATHS.placesDetails}?${new URLSearchParams({ id: 'osm:way/1', forDate }).toString()}`,
      );
    return { getDetails, ask };
  }

  it('reaches the provider', async () => {
    const { getDetails, ask } = detailsApp();
    await ask('2027-03-06');
    expect(getDetails).toHaveBeenCalledWith('osm:way/1', expect.objectContaining({ forDate: '2027-03-06' }));
  });

  it.each(['tomorrow', '06.03.2027', '2027-02-30'])('is rejected when it reads "%s"', async (forDate) => {
    const { getDetails, ask } = detailsApp();
    expect((await ask(forDate)).status).toBe(400);
    expect(getDetails).not.toHaveBeenCalled();
  });
});

describe('attributions', () => {
  it('adds third-party credits of the results to the search answer', async () => {
    const { get } = setup('full');
    const { json } = await get(API_PATHS.placesSearch, { q: 'arena' });
    expect(json.attributions).toEqual(['Google Maps', 'Listing data by Example']);
    const osm = await setup('open').get(API_PATHS.placesSearch, { q: 'Colosseum' });
    expect(osm.json.attributions).toEqual(['© OpenStreetMap contributors']);
  });
});

describe('photo redirects', () => {
  it.each([
    'https://evil.example/x.jpg',
    'https://lh3.googleusercontent.com.evil.example/x.jpg',
    'https://user@lh3.googleusercontent.com/x.jpg',
    'http://lh3.googleusercontent.com/x.jpg',
    '//lh3.googleusercontent.com/x.jpg',
    '/api/anything',
  ])('never go to %s', async (target) => {
    const { deps } = setup('full');
    const places = { ...deps.places, resolvePhoto: () => Promise.resolve(target) };
    const app = createApp(createTestDeps({ env: { mock: false, ...MODES.full }, places }));
    expect((await app.request(`${API_PATHS.placesPhoto}?ref=a`)).status).toBe(404);
  });
});

describe('upstream trouble', () => {
  it('turns a refused key into a safe error', async () => {
    const { get } = setup('full', () =>
      Response.json(
        { error: { status: 'PERMISSION_DENIED', message: 'server-key is bad' } },
        { status: 403 },
      ),
    );
    const { res, text, json } = await get(API_PATHS.placesSearch, { q: 'arena' });
    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(json.error).toMatchObject({ code: 'provider_unavailable' });
    expect(text).not.toContain('server-key');
  });

  it('answers 502 to garbage', async () => {
    const { get } = setup('open', () => new Response('<html></html>'));
    const { res, json } = await get(API_PATHS.placesSearch, { q: 'arena' });
    expect(res.status).toBe(502);
    expect(json.error).toMatchObject({ code: 'upstream_error' });
  });
});
