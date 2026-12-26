import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlaceDetailsSchema, PlaceSummarySchema } from '../../../shared/schemas.ts';
import {
  createGooglePlaces,
  DETAILS_MASKS,
  fromGoogleHours,
  SEARCH_SUMMARY_MASK,
  SUMMARY_DETAILS_MASK,
} from './google.ts';
import { fakeClock, settle, testContext, type Responder, type Sent } from './testkit.ts';
import * as fx from './__fixtures__/google.ts';
import { askMap } from './__fixtures__/openMap.ts';

const KEY = 'maps-server-key';
const ID = fx.COLOSSEUM_ID;
const near = { lat: 41.9, lng: 12.49 };
const SESSION = '6f1c2f1e-9b1d-4c55-8f7a-0d9d5d9d1a11';

/** Google's endpoints answering from fixtures; tests override what they care about. */
const google =
  (over: { search?: unknown; place?: (id: string, request: Sent) => unknown } = {}): Responder =>
  (request) => {
    const { pathname, host } = request.url;
    if (host === 'nominatim.openstreetmap.org') {
      const names = { name: 'Colosseo', 'name:en': 'Colosseum' };
      const tags = { tourism: 'attraction', ...names, opening_hours: 'Mo-Su 08:30-19:00' };
      return askMap([{ ref: 'node/5', at: { lat: 41.8902, lng: 12.4922 }, tags }], request.url);
    }
    if (pathname === '/v1/places:searchText') return over.search ?? fx.searchIds;
    if (pathname === '/v1/places:autocomplete') return fx.autocompleteAnswer;
    if (pathname.endsWith('/media')) return fx.photoMedia;
    const id = pathname.replace('/v1/places/', '');
    return over.place ? over.place(id, request) : { ...fx.fullPlace, id };
  };

function setup(
  content: 'full' | 'reference',
  respond: Responder = google(),
  autocomplete = content === 'full',
) {
  const { ctx, sent } = testContext({ googleMapsServerKey: KEY }, respond);
  return { ctx, sent, places: createGooglePlaces(ctx, { content, autocomplete }) };
}

const masks = (sent: Sent[]) => sent.map((r) => r.headers['x-goog-fieldmask']);
const body = (request: Sent | undefined) => JSON.parse(request?.body ?? '{}') as Record<string, unknown>;

beforeEach(fakeClock);

describe('reference mode (EEA)', () => {
  const location = { lat: 41.8902102, lng: 12.4922309 };

  it('asks for ids, then for coordinates only', async () => {
    const { places, sent } = setup('reference');
    const found = await settle(
      places.searchText({ query: 'Colosseum, Rome', near, type: 'attraction', languageCode: 'en-GB' }),
    );

    const [search, first, second] = sent;
    expect(sent).toHaveLength(3);
    expect(search?.method).toBe('POST');
    expect(search?.url.href).toBe('https://places.googleapis.com/v1/places:searchText');
    expect(search?.headers).toMatchObject({
      'x-goog-api-key': KEY,
      'x-goog-fieldmask': 'places.id',
      'content-type': 'application/json',
    });
    expect(body(search)).toEqual({
      textQuery: 'Colosseum, Rome',
      pageSize: 3,
      languageCode: 'en-GB',
      includedType: 'tourist_attraction',
      locationBias: { circle: { center: { latitude: 41.9, longitude: 12.49 }, radius: 20000 } },
    });
    for (const request of [first, second]) {
      expect(request?.method).toBe('GET');
      expect(request?.body).toBeUndefined();
      expect(request?.headers['x-goog-api-key']).toBe(KEY);
      expect(request?.headers['x-goog-fieldmask']).toBe('id,location');
    }
    expect(first?.url.href).toBe(`https://places.googleapis.com/v1/places/${ID}`);
    expect(found).toEqual([
      { provider: 'google', id: ID, name: 'Colosseum, Rome', location },
      { provider: 'google', id: fx.OTHER_ID, name: 'Colosseum, Rome', location },
    ]);
  });

  it('never shows anything Google said, even when the answer is full of it', async () => {
    const loaded = { places: [fx.fullPlace] };
    const { places } = setup('reference', google({ search: loaded }), true);
    const results = [
      await settle(places.searchText({ query: 'arena', limit: 1 })),
      await settle(places.getDetails(ID, { level: 'full', nameHint: 'Our own label' })),
      await settle(places.getDetails(ID)),
    ];
    const text = JSON.stringify(results);
    expect(text).not.toContain('SECRET');
    expect(text).not.toMatch(/rating|Roma RM|photo|priceLevel|utcOffset|historical/i);
  });

  it('keeps nothing of Google in the cache but coordinates', async () => {
    const { places, ctx } = setup('reference', google({ search: { places: [fx.fullPlace] } }), true);
    const stored: unknown[] = [];
    const wrap = ctx.cache.wrap.bind(ctx.cache);
    const set = ctx.cache.set.bind(ctx.cache);
    ctx.cache.wrap = (key, ttl, compute) =>
      wrap(key, ttl, async () => {
        const value = await compute();
        if (key.startsWith('google:')) stored.push([ttl, value]);
        return value;
      });
    ctx.cache.set = (key, value, ttl) => {
      if (key.startsWith('google:')) stored.push([ttl, value]);
      return set(key, value, ttl);
    };
    await settle(places.searchText({ query: 'arena', limit: 1 }));
    await settle(places.getDetails(fx.OTHER_ID, { level: 'full', nameHint: 'Ours' }));
    await settle(places.getDetails(ID, { sessionToken: SESSION }));
    expect(stored.length).toBeGreaterThan(0);
    for (const entry of stored) {
      expect(entry).toEqual([86_400, { lat: 41.8902102, lng: 12.4922309 }]);
    }
  });

  it('sends a radius as a rectangle and holds results to the circle', async () => {
    const { places, sent } = setup('reference');
    const found = await settle(
      places.searchText({
        query: 'arena',
        near,
        radiusMeters: 500,
        openNow: true,
        minRating: 4.3,
        limit: 20,
      }),
    );
    expect(body(sent[0])).toEqual({
      textQuery: 'arena',
      pageSize: 5,
      locationRestriction: {
        rectangle: {
          low: { latitude: 41.895508, longitude: 12.483965 },
          high: { latitude: 41.904492, longitude: 12.496035 },
        },
      },
      openNow: true,
      minRating: 4,
    });
    // about 1.1 km away: inside the box's corner territory, outside the radius
    expect(found).toEqual([]);
  });

  it('rejects a far-away match for a name with no area', async () => {
    const tokyo = () => ({ id: ID, location: { latitude: 35.6, longitude: 139.7 } });
    const { places } = setup('reference', google({ place: tokyo }));
    await expect(settle(places.searchText({ query: 'Colosseum', near, limit: 1 }))).resolves.toEqual([]);
  });

  it('names a search by type after the type', async () => {
    const { places, sent } = setup('reference');
    const found = await settle(places.searchText({ query: '', type: 'gallery', near }));
    expect(body(sent[0])).toMatchObject({ textQuery: 'Art gallery', includedType: 'art_gallery' });
    expect(found[0]?.name).toBe('Art gallery');
    await expect(settle(places.searchText({ query: ' ' }))).resolves.toEqual([]);
  });

  it('keeps coordinates for a day', async () => {
    const { places, sent } = setup('reference');
    await settle(places.getDetails(ID));
    vi.advanceTimersByTime(23 * 3_600_000);
    await settle(places.getDetails(`places/${ID}`));
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(2 * 3_600_000);
    await settle(places.getDetails(ID));
    expect(sent).toHaveLength(2);
  });

  it('builds details from our own label and offline data', async () => {
    const { places, sent } = setup('reference');
    const place = await settle(places.getDetails(ID, { level: 'basic', nameHint: 'Colosseum' }));
    expect(masks(sent)).toEqual(['id,location']);
    expect(place).toEqual({
      provider: 'google',
      id: ID,
      name: 'Colosseum',
      location,
      timeZone: 'Europe/Rome',
      googleMapsUri: `https://www.google.com/maps/search/?api=1&query=Colosseum&query_place_id=${ID}`,
    });
    const unnamed = await settle(places.getDetails(ID));
    expect(unnamed?.name).toBe('');
    expect(unnamed?.googleMapsUri).toContain('query=41.8902102%2C12.4922309');
  });

  it('takes opening hours from OpenStreetMap, and says so', async () => {
    const { places, sent } = setup('reference');
    const place = await settle(
      places.getDetails(ID, { level: 'planning', nameHint: 'Colosseum', forDate: '2027-03-03' }),
    );
    expect(sent.map((r) => r.url.host)).toEqual(['places.googleapis.com', 'nominatim.openstreetmap.org']);
    expect(place?.openingHours?.weekdayDescriptions?.[0]).toBe('Monday: 08:30 – 19:00');
    expect(place?.attributions).toEqual(['Opening hours from OpenStreetMap (© OpenStreetMap contributors)']);
    // without our own name there is nothing to match OpenStreetMap on
    await settle(places.getDetails(ID, { level: 'planning' }));
    expect(sent).toHaveLength(2);
  });

  it('does not look for the hours of a search phrase', async () => {
    const { places, sent } = setup('reference');
    await settle(places.getDetails(ID, { level: 'planning', nameHint: 'things to do in Rome' }));
    expect(sent.map((r) => r.url.host)).toEqual(['places.googleapis.com']);
  });

  it('closes a session only when Google autocomplete opened one', async () => {
    const off = setup('reference');
    await settle(off.places.getDetails(ID, { sessionToken: SESSION }));
    expect(off.sent[0]?.url.search).toBe('');

    const on = setup('reference', google(), true);
    await settle(on.places.getDetails(ID, { sessionToken: SESSION }));
    await settle(on.places.getDetails(ID, { sessionToken: SESSION }));
    await settle(on.places.getDetails(ID, { sessionToken: 'not a token' }));
    expect(on.sent.map((r) => r.url.search)).toEqual([
      `?sessionToken=${SESSION}`,
      `?sessionToken=${SESSION}`,
    ]);
    expect(masks(on.sent)).toEqual(['id,location', 'id,location']);
  });

  it('has no photos', async () => {
    const { places, sent } = setup('reference');
    await expect(places.resolvePhoto(`places/${ID}/photos/abc`, 400)).resolves.toBeNull();
    expect(sent).toHaveLength(0);
    expect(places.content).toBe('reference');
    expect(places.attributions()).toEqual(['Google Maps']);
  });

  it('keeps the places it could look up when one lookup fails', async () => {
    const { places } = setup(
      'reference',
      google({
        place: (id) =>
          id === ID
            ? new Response('boom', { status: 500 })
            : { id, location: { latitude: 41.9, longitude: 12.5 } },
      }),
    );
    await expect(settle(places.searchText({ query: 'arena' }))).resolves.toMatchObject([{ id: fx.OTHER_ID }]);

    const allFail = setup('reference', google({ place: () => new Response('boom', { status: 500 }) }));
    await expect(settle(allFail.places.searchText({ query: 'arena' }))).rejects.toMatchObject({
      code: 'upstream_error',
    });
  });
});

describe('full mode search', () => {
  const searchResult = { places: [fx.fullPlace, { id: 'broken' }, { nonsense: true }] };

  it('uses free ids plus details for one or two results', async () => {
    const { places, sent } = setup('full');
    const found = await settle(places.searchText({ query: 'Colosseum, Rome', limit: 1 }));
    expect(masks(sent)).toEqual(['places.id', SUMMARY_DETAILS_MASK]);
    expect(sent[1]?.url.href).toBe(`https://places.googleapis.com/v1/places/${ID}`);
    expect(SUMMARY_DETAILS_MASK).toBe(`${DETAILS_MASKS.planning},photos`);
    // Enterprise at most: nothing from the Atmosphere list
    expect(SUMMARY_DETAILS_MASK).not.toMatch(/editorialSummary|reviewSummary|serves|goodFor/);
    expect(found).toHaveLength(1);
  });

  it('pays once to find a place and then verify it', async () => {
    const { places, sent } = setup('full');
    const [match] = await settle(places.searchText({ query: 'Colosseum', limit: 1 }));
    const details = await settle(places.getDetails(match?.id ?? '', { level: 'planning' }));
    expect(details?.openingHours?.periods).toHaveLength(7);
    expect(sent).toHaveLength(2);
    // a full view needs more than the summary fetched
    await settle(places.getDetails(ID, { level: 'full' }));
    expect(sent).toHaveLength(3);
  });

  it('uses one text search for a list, with exactly the summary fields', async () => {
    const { places, sent } = setup('full', google({ search: searchResult }));
    const found = await settle(places.searchText({ query: 'sights in Rome', near, languageCode: 'en' }));

    expect(sent).toHaveLength(1);
    expect(sent[0]?.headers['x-goog-fieldmask']).toBe(SEARCH_SUMMARY_MASK);
    expect(SEARCH_SUMMARY_MASK).toBe(
      'places.id,places.displayName,places.formattedAddress,places.location,places.types,places.primaryType,places.primaryTypeDisplayName,places.businessStatus,places.googleMapsUri,places.attributions,places.rating,places.userRatingCount,places.priceLevel,places.currentOpeningHours.openNow,places.photos',
    );
    expect(body(sent[0])).toMatchObject({ textQuery: 'sights in Rome', pageSize: 10, languageCode: 'en' });
    expect(found).toEqual([
      {
        provider: 'google',
        id: ID,
        name: 'SECRET Colosseum',
        address: 'SECRET Piazza del Colosseo, 1, 00184 Roma RM, Italy',
        location: { lat: 41.8902102, lng: 12.4922309 },
        types: ['tourist_attraction', 'historical_landmark'],
        primaryType: 'historical_landmark',
        primaryTypeLabel: 'SECRET Historical landmark',
        rating: 4.7,
        userRatingCount: 400000,
        priceLevel: 2,
        photo: {
          url: `/api/places/photo?ref=places%2F${ID}%2Fphotos%2FAeXaMPLe_Photo-1`,
          widthPx: 4000,
          heightPx: 3000,
          attributions: [{ name: 'SECRET Ada', url: 'https://maps.google.com/maps/contrib/1' }],
          source: 'google',
        },
        googleMapsUri: 'https://maps.google.com/?cid=SECRET',
        openNow: false,
        businessStatus: 'operational',
        attributions: ['Google Maps', 'Listing data by Example'],
      },
    ]);
    expect(() => PlaceSummarySchema.parse(found[0])).not.toThrow();
  });

  it('keeps Google content no longer than ten minutes', async () => {
    const { places, sent } = setup('full', google({ search: searchResult }));
    const search = () => settle(places.searchText({ query: 'sights' }));
    await search();
    await search();
    vi.advanceTimersByTime(11 * 60_000);
    await search();
    expect(sent).toHaveLength(2);
  });

  it('does not stretch the life of content by copying it between caches', async () => {
    const { places, sent } = setup('full');
    const search = () => settle(places.searchText({ query: 'Colosseum', limit: 1 }));
    await search();
    vi.advanceTimersByTime(9 * 60_000);
    // the free id search is asked again, the details are still fresh
    await search();
    expect(sent).toHaveLength(3);
    vi.advanceTimersByTime(2 * 60_000);
    await settle(places.getDetails(ID, { level: 'planning' }));
    expect(sent).toHaveLength(4);
  });

  it('understands an empty answer', async () => {
    const { places } = setup('full', google({ search: {} }));
    await expect(settle(places.searchText({ query: 'nothing' }))).resolves.toEqual([]);
    await expect(settle(places.searchText({ query: 'nothing', limit: 1 }))).resolves.toEqual([]);
  });
});

describe('full mode details', () => {
  it.each([
    [
      'basic',
      'id,displayName,formattedAddress,location,types,primaryType,primaryTypeDisplayName,businessStatus,movedPlaceId,googleMapsUri,attributions',
    ],
    [
      'planning',
      `${DETAILS_MASKS.basic},rating,userRatingCount,priceLevel,regularOpeningHours,currentOpeningHours,timeZone,utcOffsetMinutes,accessibilityOptions`,
    ],
    [
      'full',
      `${DETAILS_MASKS.planning},photos,websiteUri,internationalPhoneNumber,nationalPhoneNumber,editorialSummary,reviewSummary,servesVegetarianFood,goodForChildren,goodForGroups,menuForChildren,reservable,outdoorSeating,liveMusic,restroom,allowsDogs,dineIn,takeout,delivery`,
    ],
  ] as const)('asks for the %s fields only', async (level, mask) => {
    const { places, sent } = setup('full');
    await settle(places.getDetails(ID, { level, languageCode: 'it' }));
    expect(sent[0]?.url.href).toBe(`https://places.googleapis.com/v1/places/${ID}?languageCode=it`);
    expect(sent[0]?.headers['x-goog-fieldmask']).toBe(mask);
  });

  it('maps everything a full view shows', async () => {
    const { places } = setup('full');
    const place = await settle(places.getDetails(ID, { level: 'full' }));
    expect(place).toMatchObject({
      websiteUri: 'https://colosseo.example/SECRET',
      phone: '+39 06 SECRET',
      timeZone: 'Europe/Rome',
      utcOffsetMinutes: 60,
      editorialSummary: 'SECRET Ancient amphitheatre.',
      reviewSummary: 'SECRET Visitors praise the scale. (Summarized with Gemini)',
      reviewSummaryFlagUri: 'https://www.google.com/local/review/rap/report?postId=1',
      accessibility: { wheelchairAccessibleEntrance: true, wheelchairAccessibleRestroom: false },
      attributes: { goodForChildren: true, restroom: false },
      attributions: ['Google Maps', 'Listing data by Example'],
    });
    expect(place?.openingHours?.periods).toHaveLength(7);
    expect(() => PlaceDetailsSchema.parse(place)).not.toThrow();
    // stored trips drop proxy photos unless the ref says another provider: a Google ref must not
    const ref = new URL(place?.photos?.[0]?.url ?? '', 'https://x.invalid').searchParams.get('ref');
    expect(ref).toMatch(/^places\//);
  });

  it('shows no review digest without its disclosure', async () => {
    const { places } = setup(
      'full',
      google({ place: (id) => ({ id, reviewSummary: { text: { text: 'Lovely' } } }) }),
    );
    const place = await settle(places.getDetails(ID, { level: 'full' }));
    expect(place?.reviewSummary).toBeUndefined();
    expect(place?.attributions).toEqual(['Google Maps']);
  });

  it.each([
    // TEST_NOW is 2027-03-01
    ['2027-03-02', 1],
    ['2027-03-07', 1],
    ['2027-03-08', 7],
    ['2027-02-28', 7],
    [undefined, 7],
  ])('uses this week’s special hours only for a date in this week (%s)', async (forDate, periods) => {
    const { places } = setup('full');
    const place = await settle(places.getDetails(ID, { level: 'planning', forDate }));
    expect(place?.openingHours?.periods).toHaveLength(periods);
  });

  it.each([
    ['plaza', 1],
    ['church', undefined],
  ])('knows without being told whether a %s is open at any hour', async (primaryType, periods) => {
    const { places } = setup('full', google({ place: (id) => ({ id, primaryType }) }));
    const place = await settle(places.getDetails(ID, { level: 'planning' }));
    expect(place?.openingHours?.periods.length).toBe(periods);
  });

  it('follows a moved place once', async () => {
    const moved = 'ChIJ2222222222222222222222';
    const { places, sent } = setup(
      'full',
      google({ place: (id) => ({ id, movedPlaceId: id === ID ? moved : ID, displayName: { text: id } }) }),
    );
    await expect(settle(places.getDetails(ID))).resolves.toMatchObject({ id: moved, name: moved });
    expect(sent).toHaveLength(2);

    const gone = setup(
      'full',
      google({
        place: (id) => (id === ID ? { id, movedPlaceId: moved } : new Response('{}', { status: 404 })),
      }),
    );
    await expect(settle(gone.places.getDetails(ID))).resolves.toMatchObject({ id: ID });
  });

  it('reports a permanently closed place', async () => {
    const { places } = setup(
      'full',
      google({ place: (id) => ({ id, businessStatus: 'CLOSED_PERMANENTLY' }) }),
    );
    await expect(settle(places.getDetails(ID))).resolves.toMatchObject({
      businessStatus: 'closed_permanently',
    });
  });

  it('drops single broken fields instead of failing', async () => {
    const odd = {
      id: ID,
      rating: 'five',
      userRatingCount: -1,
      priceLevel: 'PRICE_LEVEL_UNSPECIFIED',
      location: {},
      photos: [{ name: '../../secret' }, null],
      websiteUri: 'javascript:alert(1)',
      timeZone: { id: 'Mars/Olympus' },
      regularOpeningHours: { periods: [{ open: { day: 9 } }] },
    };
    const { places } = setup('full', google({ place: () => odd }));
    const place = await settle(places.getDetails(ID, { level: 'full', forDate: '2027-03-02' }));
    expect(() => PlaceDetailsSchema.parse(place)).not.toThrow();
    expect(JSON.parse(JSON.stringify(place))).toEqual({
      provider: 'google',
      id: ID,
      name: '',
      attributions: ['Google Maps'],
    });
  });

  it('spends nothing on ids that are not Google ids', async () => {
    const { places, sent } = setup('full');
    for (const id of ['osm:node/1', 'a b', '..', '%2e%2e', 'x'.repeat(400)]) {
      await expect(settle(places.getDetails(id))).resolves.toBeNull();
    }
    expect(sent).toHaveLength(0);
  });
});

describe('errors', () => {
  const failing = (status: number, error: object) =>
    setup('full', () => Response.json({ error }, { status }));

  it('answers null for an unknown or malformed id', async () => {
    const missing = failing(404, { status: 'NOT_FOUND' });
    await expect(settle(missing.places.getDetails(ID))).resolves.toBeNull();
    const invalid = failing(400, { status: 'INVALID_ARGUMENT', message: 'Not a valid Place ID.' });
    await expect(settle(invalid.places.getDetails(ID))).resolves.toBeNull();
  });

  it('says the provider is unavailable when the key is refused, without repeating it', async () => {
    const { places, ctx } = failing(403, { status: 'PERMISSION_DENIED', message: `Key ${KEY} is blocked.` });
    const logged = vi.spyOn(ctx.logger, 'error');
    const failure = await settle(places.getDetails(ID)).catch((err: unknown) => err);
    expect(failure).toMatchObject({ code: 'provider_unavailable' });
    expect(String((failure as Error).message)).not.toContain(KEY);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(KEY);
    expect(JSON.stringify(logged.mock.calls)).toContain('PERMISSION_DENIED');
  });

  it('recognises the 400 Google sends for a key it does not accept', async () => {
    const { places } = failing(400, {
      status: 'INVALID_ARGUMENT',
      message: 'API key not valid. Please pass a valid API key.',
    });
    await expect(settle(places.searchText({ query: 'x' }))).rejects.toMatchObject({
      code: 'provider_unavailable',
    });
  });

  it.each([
    [400, 'upstream_error'],
    [429, 'rate_limited'],
    [500, 'upstream_error'],
  ])('maps status %i to %s', async (status, code) => {
    const { places } = failing(status, { status: 'X', message: 'Bad field mask' });
    await expect(settle(places.searchText({ query: 'x' }))).rejects.toMatchObject({ code });
  });

  it.each(['not json', '[]', '{"places": 5}'])('rejects the answer %j', async (answer) => {
    const { places } = setup('full', () => new Response(answer));
    await expect(settle(places.searchText({ query: 'x' }))).rejects.toMatchObject({ code: 'upstream_error' });
  });

  it('does nothing for a caller that has gone', async () => {
    const { places, sent } = setup('full');
    const signal = AbortSignal.abort();
    await expect(places.searchText({ query: 'x', signal })).rejects.toMatchObject({ code: 'aborted' });
    await expect(places.getDetails(ID, { signal })).rejects.toMatchObject({ code: 'aborted' });
    await expect(places.autocomplete({ input: 'rome', kind: 'place', signal })).rejects.toMatchObject({
      code: 'aborted',
    });
    expect(sent).toHaveLength(0);
  });

  it('does not fail one caller because another one left', async () => {
    const { places, sent } = setup('full');
    const controller = new AbortController();
    const first = places.getDetails(ID, { signal: controller.signal });
    const second = places.getDetails(ID);
    controller.abort();
    await expect(settle(first)).rejects.toMatchObject({ code: 'aborted' });
    await expect(settle(second)).resolves.toMatchObject({ id: ID });
    expect(sent.length).toBeLessThanOrEqual(2);
  });

  it('stops looking places up once the caller leaves', async () => {
    const controller = new AbortController();
    const many = { places: Array.from({ length: 5 }, (_, i) => ({ id: `ChIJplace${i}` })) };
    const { places, sent } = setup(
      'reference',
      google({
        search: many,
        place: (id) => {
          controller.abort();
          return { id, location: { latitude: 41.9, longitude: 12.5 } };
        },
      }),
    );
    await expect(
      settle(places.searchText({ query: 'x', limit: 5, signal: controller.signal })),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(sent.length).toBeLessThan(6);
  });
});

describe('autocomplete', () => {
  it.each([
    ['destination', ['(regions)']],
    ['lodging', ['lodging', 'hotel', 'hostel', 'bed_and_breakfast', 'guest_house']],
    ['transit_hub', ['airport', 'train_station', 'transit_station', 'bus_station', 'ferry_terminal']],
    ['place', undefined],
  ] as const)('limits %s suggestions to its types', async (kind, types) => {
    const { places, sent } = setup('full');
    await settle(
      places.autocomplete({ input: 'rom', kind, sessionToken: SESSION, near, languageCode: 'en' }),
    );
    expect(sent[0]?.method).toBe('POST');
    expect(sent[0]?.url.href).toBe('https://places.googleapis.com/v1/places:autocomplete');
    expect(sent[0]?.headers['x-goog-api-key']).toBe(KEY);
    expect(sent[0]?.headers['x-goog-fieldmask']).toBe(
      'suggestions.placePrediction.placeId,suggestions.placePrediction.text.text,suggestions.placePrediction.structuredFormat.mainText.text,suggestions.placePrediction.structuredFormat.secondaryText.text,suggestions.placePrediction.types',
    );
    expect(body(sent[0])).toEqual({
      input: 'rom',
      languageCode: 'en',
      sessionToken: SESSION,
      ...(types ? { includedPrimaryTypes: types } : {}),
      locationBias: { circle: { center: { latitude: 41.9, longitude: 12.49 }, radius: 50000 } },
    });
  });

  it('maps place suggestions and biases by region without a position', async () => {
    const { places, sent } = setup('full');
    const suggestions = await settle(
      places.autocomplete({ input: 'Rom', kind: 'destination', languageCode: 'en-GB' }),
    );
    expect(body(sent[0])).toMatchObject({ regionCode: 'gb' });
    expect(suggestions).toEqual([
      {
        provider: 'google',
        placeId: 'ChIJu46S-ZZhLxMROG5lkwZ3D7k',
        primaryText: 'Rome',
        secondaryText: 'Metropolitan City of Rome Capital, Italy',
        types: ['locality', 'political'],
      },
    ]);
  });

  it('stays silent when disabled or with a single letter', async () => {
    const off = setup('reference');
    await expect(off.places.autocomplete({ input: 'Rome', kind: 'place' })).resolves.toEqual([]);
    expect(off.places.autocompleteProviderId).toBeUndefined();
    const on = setup('full');
    await expect(on.places.autocomplete({ input: 'R', kind: 'place' })).resolves.toEqual([]);
    expect([...off.sent, ...on.sent]).toHaveLength(0);
    expect(on.places.autocompleteProviderId).toBe('google');
  });
});

describe('resolvePhoto', () => {
  const ref = `places/${ID}/photos/AeXaMPLe_Photo-1`;

  it('asks the media endpoint for the image address', async () => {
    const { places, sent } = setup('full');
    await expect(settle(places.resolvePhoto(ref, 800))).resolves.toBe(fx.photoMedia.photoUri);
    expect(sent[0]?.url.href).toBe(
      `https://places.googleapis.com/v1/${ref}/media?maxWidthPx=800&skipHttpRedirect=true`,
    );
    expect(sent[0]?.method).toBe('GET');
    expect(sent[0]?.headers['x-goog-api-key']).toBe(KEY);
    expect(sent[0]?.headers['x-goog-fieldmask']).toBeUndefined();
  });

  it('rounds widths up so that near-identical requests are billed once', async () => {
    const { places, sent } = setup('full');
    await settle(places.resolvePhoto(ref, 750));
    await settle(places.resolvePhoto(ref, 800));
    expect(sent).toHaveLength(1);
    await settle(places.resolvePhoto(ref, 801));
    expect(sent[1]?.url.searchParams.get('maxWidthPx')).toBe('1000');
  });

  it('refuses anything that is not a photo name', async () => {
    const { places, sent } = setup('full');
    for (const bad of ['mock-1', `places/${ID}`, `${ref}/media`, `places/../photos/x`, `${ref}?key=1`]) {
      await expect(places.resolvePhoto(bad, 400)).resolves.toBeNull();
    }
    expect(sent).toHaveLength(0);
  });

  it.each([
    'http://lh3.googleusercontent.com/x',
    'https://evil.example/x',
    'https://googleusercontent.com.evil.example/x',
    'javascript:alert(1)',
  ])('does not pass on %s', async (photoUri) => {
    const { places } = setup('full', () => ({ photoUri }));
    await expect(settle(places.resolvePhoto(ref, 400))).resolves.toBeNull();
  });

  it.each([404, 400])('answers null for an expired photo name (%i)', async (status) => {
    const { places } = setup('full', () => Response.json({ error: { status: 'X' } }, { status }));
    await expect(settle(places.resolvePhoto(ref, 400))).resolves.toBeNull();
  });
});

describe('fromGoogleHours', () => {
  const point = (day: number, hour: number, minute = 0, truncated?: boolean) => ({
    day,
    hour,
    minute,
    truncated,
  });

  it('keeps overnight periods and the day numbering', () => {
    expect(fromGoogleHours({ periods: [{ open: point(5, 18), close: point(6, 2) }] })?.periods).toEqual([
      { open: { day: 5, hour: 18, minute: 0 }, close: { day: 6, hour: 2, minute: 0 } },
    ]);
  });

  it('reads the two ways a place that never closes is written', () => {
    const always = [{ open: { day: 0, hour: 0, minute: 0 } }];
    expect(fromGoogleHours({ periods: [{ open: point(0, 0) }] })?.periods).toEqual(always);
    // the current-hours form: one period cut off at both ends of the window
    expect(
      fromGoogleHours({ periods: [{ open: point(1, 0, 0, true), close: point(0, 23, 59, true) }] })?.periods,
    ).toEqual(always);
  });

  it('knows nothing without periods', () => {
    expect(fromGoogleHours(undefined)).toBeUndefined();
    expect(fromGoogleHours({ openNow: false })).toBeUndefined();
  });
});
