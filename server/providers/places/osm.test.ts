import { beforeEach, describe, expect, it } from 'vitest';
import { createOsmPlaces } from './osm.ts';
import { byHost, down, fakeClock, onMap, settle, testContext, type Responder } from './testkit.ts';
import * as fx from './__fixtures__/open.ts';

const rome = { lat: 41.9, lng: 12.49 };

function setup(respond: Responder, env = {}) {
  const { ctx, sent } = testContext(env, respond);
  return { ctx, sent, places: createOsmPlaces(ctx) };
}

beforeEach(fakeClock);

describe('searchText', () => {
  it('tells where a place is and what it is', async () => {
    const { places, sent } = setup(byHost({ 'nominatim.openstreetmap.org/search': [fx.nominatimPantheon] }));
    const found = await settle(places.searchText({ query: 'Pantheon, Rome', near: rome, limit: 2 }));
    expect(found).toEqual([
      {
        provider: 'osm',
        id: 'osm:way/60000',
        name: 'Pantheon',
        address: 'Piazza della Rotonda, 00186 Rome, Italy',
        location: { lat: 41.8986, lng: 12.4768 },
        types: ['attraction', 'tourism=attraction'],
        primaryType: 'attraction',
        primaryTypeLabel: 'Attraction',
        openNow: true,
      },
    ]);
    expect(sent.map((request) => [request.method, request.headers['user-agent']])).toEqual([
      ['GET', 'Cicerone-test'],
    ]);
  });

  it('asks the servers of the owner, in a language that they speak', async () => {
    const { places, sent } = setup(
      byHost({ 'photon.example/api': fx.photonAnswer(fx.colosseum), 'nominatim.example': [] }),
      { photonUrl: 'https://photon.example/api/', nominatimUrl: 'https://nominatim.example/search' },
    );
    const search = { query: 'Colosseo, Rome', near: rome, limit: 5 };
    await settle(places.searchText({ ...search, languageCode: 'it' }));
    await settle(places.searchText({ ...search, languageCode: 'de-DE' }));
    const languages = sent
      .filter(({ url }) => !url.pathname.endsWith('/lookup'))
      .map(({ url }) => [url.host, url.searchParams.get('lang') ?? url.searchParams.get('accept-language')]);
    expect(languages).toEqual([
      ['nominatim.example', 'it'],
      ['photon.example', null],
      ['nominatim.example', 'de'],
      ['photon.example', 'de'],
    ]);
  });

  it('lists a place once that is mapped as a point and as a building', async () => {
    const point = { ...fx.nominatimPantheon, osm_type: 'node', osm_id: 5, lat: '41.89861' };
    const { places } = setup(
      byHost({
        'photon.komoot.io': fx.photonAnswer(),
        'nominatim.openstreetmap.org': [fx.nominatimPantheon, point],
      }),
    );
    const found = await settle(places.searchText({ query: 'Pantheon', near: rome, limit: 5 }));
    expect(found).toHaveLength(1);
  });

  it('does not look up again what Nominatim just told in full', async () => {
    const { places, sent } = setup(byHost({ 'nominatim.openstreetmap.org': [fx.nominatimPantheon] }));
    const [found] = await settle(places.searchText({ query: 'Pantheon, Rome', near: rome, limit: 2 }));
    const details = await settle(places.getDetails(found!.id, { level: 'planning', forDate: '2027-03-06' }));
    expect(details).toMatchObject({ name: 'Pantheon', phone: '+39 06 6830 0230' });
    expect(details?.openingHours).toBeDefined();
    expect(sent).toHaveLength(1);
    // another language has other names
    await settle(places.getDetails(found!.id, { languageCode: 'it' }));
    expect(sent).toHaveLength(2);
  });
});

it('reads many places ahead, those that are on the map', async () => {
  const { places, sent } = setup(() => []);
  const ids = ['osm:way/1', 'osm:way/2', 'osm:geonames/9', 'elsewhere'];
  await settle(Promise.resolve(places.prefetch?.(ids)));
  expect(sent.map((request) => request.url.searchParams.get('osm_ids'))).toEqual(['W1,W2']);
});

describe('getDetails', () => {
  const details = () =>
    setup(
      byHost({
        'nominatim.openstreetmap.org/lookup': [fx.nominatimPantheon],
        'www.wikidata.org': fx.wikidataPantheon,
        'en.wikipedia.org': fx.wikipediaPantheon,
        'commons.wikimedia.org': fx.commonsPantheon,
      }),
    );

  it('looks the object up and maps its tags', async () => {
    const { places, sent } = details();
    const place = await settle(
      places.getDetails('osm:way/60000', { level: 'planning', forDate: '2027-03-06' }),
    );

    expect(sent).toHaveLength(1);
    expect(sent[0]?.url.origin + (sent[0]?.url.pathname ?? '')).toBe(
      'https://nominatim.openstreetmap.org/lookup',
    );
    expect(Object.fromEntries(sent[0]?.url.searchParams ?? [])).toEqual({
      osm_ids: 'W60000',
      format: 'jsonv2',
      addressdetails: '1',
      extratags: '1',
      namedetails: '1',
      'accept-language': 'en',
    });
    expect(place).toMatchObject({
      provider: 'osm',
      id: 'osm:way/60000',
      name: 'Pantheon',
      address: 'Piazza della Rotonda, 00186 Rome, Italy',
      timeZone: 'Europe/Rome',
      websiteUri: 'https://www.pantheonroma.example/visit',
      phone: '+39 06 6830 0230',
      accessibility: { wheelchairAccessibleEntrance: true, wheelchairAccessibleRestroom: false },
      attributions: ['© OpenStreetMap contributors'],
    });
    expect(place?.openingHours?.weekdayDescriptions?.slice(5)).toEqual([
      'Saturday: 09:00 – 19:00',
      'Sunday: 09:00 – 13:00',
    ]);
    // TEST_NOW is Monday 10:00 in Rome, although the hours were asked for Saturday's week
    expect(place?.openNow).toBe(true);
    expect(place?.wikipediaUrl).toBeUndefined();
  });

  it.each([
    ['a square', { place: 'square', tourism: 'attraction' }, 'Open 24 hours'],
    ['a bridge', { man_made: 'bridge' }, 'Open 24 hours'],
    ['a street', { highway: 'pedestrian' }, 'Open 24 hours'],
    ['a square that is closed at night', { place: 'square', opening_hours: '08:00-20:00' }, '08:00 – 20:00'],
    ['a square of hours that nobody can read', { place: 'square', opening_hours: 'ask Ugo' }, undefined],
    ['a church', { amenity: 'place_of_worship', religion: 'christian' }, undefined],
    ['a painting, which may hang in a museum', { tourism: 'artwork' }, undefined],
  ])('knows that what has no door is open at any hour: %s', async (_what, tags, monday) => {
    const { places } = setup(onMap([{ ref: 'way/7', at: rome, tags: { name: 'Seen', ...tags } }]));
    const place = await settle(places.getDetails('osm:way/7', { level: 'planning', forDate: '2027-03-06' }));
    expect(place?.name).toBe('Seen');
    expect(place?.openingHours?.weekdayDescriptions?.[0]).toBe(monday && `Monday: ${monday}`);
    expect(place?.openNow).toBe(monday && true);
  });

  it('adds the article and a credited Wikimedia photo to a full view', async () => {
    const { places, sent } = details();
    const place = await settle(places.getDetails('osm:way/60000', { level: 'full', languageCode: 'en-GB' }));

    expect(sent.map((r) => r.url.href)).toEqual([
      expect.stringContaining('/lookup?osm_ids=W60000'),
      'https://www.wikidata.org/w/api.php?action=wbgetentities&ids=Q99309&props=sitelinks&format=json',
      'https://en.wikipedia.org/api/rest_v1/page/summary/Pantheon%2C_Rome',
      'https://commons.wikimedia.org/w/api.php?action=query&titles=File%3APantheon_front.jpg&prop=imageinfo&iiprop=url%7Cextmetadata&iiurlwidth=960&format=json&formatversion=2',
    ]);
    expect(place?.openNow).toBe(true);
    expect(place?.blurb).toBe(
      'The Pantheon is a former Roman temple and, since 609 AD, a Catholic church in Rome.',
    );
    expect(place?.wikipediaUrl).toBe('https://en.wikipedia.org/wiki/Pantheon,_Rome');
    expect(place?.attributions).toEqual([
      '© OpenStreetMap contributors',
      'Text from Wikipedia, CC BY-SA 4.0',
    ]);
    // a direct Wikimedia address: it may be stored, unlike anything behind our photo proxy
    expect(place?.photo).toEqual({
      url: fx.commonsPantheon.query.pages[0]?.imageinfo[0]?.thumburl,
      widthPx: 960,
      heightPx: 640,
      attributions: [
        {
          name: 'Jane & Co (CC BY-SA 4.0)',
          url: 'https://commons.wikimedia.org/wiki/File:Pantheon_front.jpg',
        },
      ],
      source: 'wikimedia',
    });
    expect(place?.photos).toEqual([place?.photo]);
  });

  it('shows the small photo of the article when Commons does not answer', async () => {
    const { places } = setup(
      byHost({
        'nominatim.openstreetmap.org': [fx.nominatimPantheon],
        'www.wikidata.org': fx.wikidataPantheon,
        'en.wikipedia.org': fx.wikipediaPantheon,
        'commons.wikimedia.org': down,
      }),
    );
    const place = await settle(places.getDetails('osm:way/60000', { level: 'full' }));
    expect(place?.photo).toEqual({
      url: fx.wikipediaPantheon.thumbnail.source,
      widthPx: 330,
      heightPx: 220,
      // the page of the file names the author
      attributions: [
        { name: 'Wikimedia Commons', url: 'https://commons.wikimedia.org/wiki/File:Pantheon_front.jpg' },
      ],
      source: 'wikimedia',
    });
  });

  it('does without Wikipedia when it fails, and skips photos that are not free', async () => {
    const failing = setup(
      byHost({
        'nominatim.openstreetmap.org': [fx.nominatimPantheon],
        'www.wikidata.org': down,
        'it.wikipedia.org': down,
      }),
    );
    await expect(
      settle(failing.places.getDetails('osm:way/60000', { level: 'full' })),
    ).resolves.toMatchObject({
      name: 'Pantheon',
      attributions: ['© OpenStreetMap contributors'],
    });

    const fairUse = 'https://upload.wikimedia.org/wikipedia/en/thumb/a/aa/Logo.jpg/330px-Logo.jpg';
    const notFree = setup(
      byHost({
        'nominatim.openstreetmap.org': [fx.nominatimPantheon],
        'www.wikidata.org': fx.wikidataPantheon,
        'en.wikipedia.org': {
          ...fx.wikipediaPantheon,
          thumbnail: { source: fairUse },
          originalimage: undefined,
        },
      }),
    );
    const place = await settle(notFree.places.getDetails('osm:way/60000', { level: 'full' }));
    expect(place?.blurb).toBeTruthy();
    expect(place?.photo).toBeUndefined();
  });

  it('survives a tag that no URL can carry', async () => {
    const broken = { ...fx.nominatimPantheon, extratags: { wikipedia: 'en:\ud800' } };
    const { places } = setup(byHost({ 'nominatim.openstreetmap.org': [broken] }));
    await expect(settle(places.getDetails('osm:way/60000', { level: 'full' }))).resolves.toMatchObject({
      name: 'Pantheon',
    });
  });

  it('reads attributes and refuses a script as a website', async () => {
    const { places } = setup(byHost({ 'nominatim.openstreetmap.org': [fx.nominatimTrattoria] }));
    const place = await settle(places.getDetails('osm:node/4400'));
    expect(place?.websiteUri).toBeUndefined();
    expect(place?.accessibility).toBeUndefined();
    expect(place?.address).toBe('Via dei Vascellari 29, Rome, Italy');
    expect(place?.attributes).toEqual({
      servesVegetarianFood: true,
      servesVeganFood: false,
      outdoorSeating: true,
      reservable: false,
      takeout: true,
    });
  });

  it.each([
    ['vegan', { servesVegetarianFood: true, servesVeganFood: true }],
    ['pizza;vegetarian', { servesVegetarianFood: true }],
    ['pizza', undefined],
  ])('takes "%s" as the cuisine for what is served', async (cuisine, expected) => {
    const tagged = { ...fx.nominatimTrattoria, extratags: { cuisine } };
    const { places } = setup(byHost({ 'nominatim.openstreetmap.org': [tagged] }));
    expect((await settle(places.getDetails('osm:node/4400')))?.attributes).toEqual(expected);
  });

  it('answers null for an object that is gone and for ids that are not ours', async () => {
    const { places, sent } = setup(byHost({ 'nominatim.openstreetmap.org': [] }));
    await expect(settle(places.getDetails('osm:node/1'))).resolves.toBeNull();
    const asked = sent.length;
    for (const id of ['ChIJrRMgU7ZhLxMRxAOFkC7I8Sg', 'osm:node/1);(node', 'osm:node/', 'mock-1']) {
      await expect(settle(places.getDetails(id))).resolves.toBeNull();
    }
    expect(sent).toHaveLength(asked);
  });

  it('looks a destination suggestion up again', async () => {
    const { places, sent } = setup(
      byHost({ 'geocoding-api.open-meteo.com/v1/get': fx.openMeteoRome.results[0] }),
    );
    const place = await settle(places.getDetails('osm:geonames/3169070', { languageCode: 'fr' }));
    expect(sent[0]?.url.href).toBe('https://geocoding-api.open-meteo.com/v1/get?id=3169070&language=fr');
    expect(place).toMatchObject({
      id: 'osm:geonames/3169070',
      name: 'Rome',
      address: 'Lazio, Italy',
      timeZone: 'Europe/Rome',
    });
  });

  it('answers null for a city that the table no longer has', async () => {
    const gone = () => Response.json({ error: true, reason: 'Location ID not found.' }, { status: 400 });
    const { places } = setup(byHost({ 'geocoding-api.open-meteo.com/v1/get': gone }));
    await expect(settle(places.getDetails('osm:geonames/99999999'))).resolves.toBeNull();
  });
});
