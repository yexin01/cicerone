import { describe, expect, it } from 'vitest';
import type { Activity, PlaceRef, TransportOption } from './schemas.ts';
import { act, day, leg, option, trip } from './__fixtures__/builders.ts';
import {
  GOOGLE_MAPS_MAX_WAYPOINTS,
  GOOGLE_MAPS_MOBILE_MAX_WAYPOINTS,
  activityLinks,
  activityMapPoint,
  activityMapsUrl,
  activitySearchUrl,
  appleMapsUrl,
  flightSearchUrl,
  geoUri,
  googleMapsDayRouteUrl,
  googleMapsDirectionsUrl,
  googleMapsPlaceUrl,
  isSafeHttpUrl,
  isValidCoordinates,
  openStreetMapUrl,
  restaurantSearchUrl,
  staySearchUrl,
  trainSearchUrl,
  webSearchUrl,
  wikimediaImageCredit,
} from './links.ts';
import type { MapPoint } from './links.ts';

/** Parameter names of the documented Maps URL forms; `api=1` is mandatory on both. */
const SEARCH_PARAMS = ['api', 'query', 'query_place_id'];
const DIRECTIONS_PARAMS = [
  'api',
  'origin',
  'origin_place_id',
  'destination',
  'destination_place_id',
  'travelmode',
  'waypoints',
  'waypoint_place_ids',
  'dir_action',
];

function read(url: string): Record<string, string> {
  const parsed = new URL(url);
  const params = Object.fromEntries(parsed.searchParams);
  if (parsed.pathname === '/maps/search/' || parsed.pathname === '/maps/dir/') {
    expect(parsed.origin).toBe('https://www.google.com');
    const documented = parsed.pathname === '/maps/dir/' ? DIRECTIONS_PARAMS : SEARCH_PARAMS;
    for (const key of Object.keys(params)) expect(documented).toContain(key);
    expect(params.api).toBe('1');
  }
  expect(url.length).toBeLessThanOrEqual(2048);
  return params;
}

const at = (lat: number, lng: number) => ({ lat, lng });
const googleRef: PlaceRef = {
  provider: 'google',
  id: 'ChIJ_abc-1',
  name: 'Google name',
  address: 'Google addr',
};
const osmRef: PlaceRef = { provider: 'osm', id: 'osm:node/42', name: 'Trattoria Mario' };

describe('isSafeHttpUrl', () => {
  it.each([
    'http://example.com',
    'https://example.com/a?b=c#d',
    'HTTPS://EXAMPLE.COM',
    'https://例え.jp/パス',
    'https://example.com:8443/x y',
  ])('accepts %s', (url) => {
    expect(isSafeHttpUrl(url)).toBe(true);
  });

  it.each<[unknown]>([
    ['javascript:alert(1)'],
    ['JavaScript:alert(1)'],
    ['java\tscript:alert(1)'],
    ['data:text/html,x'],
    ['file:///etc/passwd'],
    ['mailto:a@example.com'],
    ['//example.com'],
    ['/relative'],
    ['example.com'],
    ['https:example.com'],
    ['https:///example.com'],
    ['https://'],
    ['https://user@example.com'],
    ['https://user:pass@example.com'],
    [' https://example.com'],
    ['https://example.com\n'],
    ['https://exa\u0000mple.com'],
    [''],
    [undefined],
    [null],
    [42],
  ])('rejects %j', (url) => {
    expect(isSafeHttpUrl(url)).toBe(false);
  });
});

describe('isValidCoordinates', () => {
  it.each([
    [at(0, 0), true],
    [at(-90, 180), true],
    [at(91, 0), false],
    [at(0, -181), false],
    [at(Number.NaN, 0), false],
    [at(0, Number.POSITIVE_INFINITY), false],
    [undefined, false],
  ])('%o -> %s', (value, expected) => {
    expect(isValidCoordinates(value)).toBe(expected);
  });
});

describe('wikimediaImageCredit', () => {
  const page = 'https://commons.wikimedia.org/wiki/File:Colosseo_2020.jpg';

  it('links an original or a thumbnail to its file page', () => {
    const original = 'https://upload.wikimedia.org/wikipedia/commons/d/de/Colosseo_2020.jpg';
    const thumb =
      'https://upload.wikimedia.org/wikipedia/commons/thumb/d/de/Colosseo_2020.jpg/640px-Colosseo_2020.jpg';
    expect(wikimediaImageCredit(original)).toEqual({ name: 'Wikimedia Commons', url: page });
    expect(wikimediaImageCredit(thumb)).toEqual({ name: 'Wikimedia Commons', url: page });
    // a rendered thumbnail of a vector file keeps the file's own name
    expect(
      wikimediaImageCredit(
        'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Map.svg/320px-Map.svg.png',
      )?.url,
    ).toBe('https://commons.wikimedia.org/wiki/File:Map.svg');
  });

  it('keeps the file name encoded exactly as served', () => {
    const credit = wikimediaImageCredit(
      'https://upload.wikimedia.org/wikipedia/commons/0/0b/Caf%C3%A9_%22A%22%2C_Lisbon%3F.jpg',
    );
    expect(credit?.url).toBe('https://commons.wikimedia.org/wiki/File:Caf%C3%A9_%22A%22%2C_Lisbon%3F.jpg');
    expect(isSafeHttpUrl(credit?.url)).toBe(true);
  });

  it('gives no credit for anything else', () => {
    for (const url of [
      undefined,
      '',
      'not a url',
      '/demo/city.svg',
      'https://example.com/wikipedia/commons/d/de/Colosseo_2020.jpg',
      'http://upload.wikimedia.org/wikipedia/commons/d/de/Colosseo_2020.jpg',
      'https://upload.wikimedia.org.evil.example/wikipedia/commons/d/de/Colosseo_2020.jpg',
      // a file that one Wikipedia hosts itself is often not free to reuse
      'https://upload.wikimedia.org/wikipedia/en/d/de/Logo.png',
      'https://upload.wikimedia.org/wikipedia/commons/d/zz/Colosseo_2020.jpg',
      'https://upload.wikimedia.org/wikipedia/commons/archive/d/de/2020_Colosseo.jpg',
      'https://upload.wikimedia.org/wikipedia/commons/d/de/',
      'https://upload.wikimedia.org/wikipedia/commons/',
    ]) {
      expect(wikimediaImageCredit(url)).toBeUndefined();
    }
  });
});

describe('googleMapsPlaceUrl', () => {
  it.each([
    'Café de Flore',
    'Santa Maria del Fiore, Florence',
    'Fish & Chips? #1 = 100%',
    '浅草寺 (Sensō-ji)',
    'Μοναστηράκι',
    'متحف اللوفر',
    'Gelato 🍨 bar',
  ])('round-trips the name %s', (name) => {
    const params = read(googleMapsPlaceUrl({ name }));
    expect(params).toEqual({ api: '1', query: name });
  });

  it('percent-encodes rather than concatenating', () => {
    expect(googleMapsPlaceUrl({ name: 'A&B, C+D' })).toBe(
      'https://www.google.com/maps/search/?api=1&query=A%26B%2C+C%2BD',
    );
  });

  it('adds query_place_id for a Google place id and still sends a query', () => {
    expect(read(googleMapsPlaceUrl({ name: 'Uffizi', placeId: 'ChIJ_abc-1' }))).toEqual({
      api: '1',
      query: 'Uffizi',
      query_place_id: 'ChIJ_abc-1',
    });
    expect(read(googleMapsPlaceUrl({ name: '', placeId: 'ChIJ_abc-1' })).query).toBe('ChIJ_abc-1');
  });

  it.each(['osm:node/42', 'wiki:en:Uffizi', 'mock:1', 'a b', ''])('never passes %j to Google', (placeId) => {
    expect(read(googleMapsPlaceUrl({ name: 'X', placeId }))).not.toHaveProperty('query_place_id');
  });

  it('falls back to coordinates, then to the map itself', () => {
    expect(read(googleMapsPlaceUrl({ name: ' ', coordinates: at(41.8902, 12.4922) })).query).toBe(
      '41.8902,12.4922',
    );
    expect(read(googleMapsPlaceUrl({ name: '', coordinates: at(0.0000001, -0.00000001) })).query).toBe('0,0');
    expect(googleMapsPlaceUrl({ name: '', coordinates: at(200, 0) })).toBe('https://www.google.com/maps');
  });

  it('survives lone surrogates and very long names', () => {
    expect(() => googleMapsPlaceUrl({ name: 'bad \uD800 surrogate' })).not.toThrow();
    expect(Array.from(read(googleMapsPlaceUrl({ name: '寺'.repeat(900) })).query!)).toHaveLength(150);
  });
});

describe('googleMapsDirectionsUrl', () => {
  const origin: MapPoint = { name: 'Hotel', coordinates: at(43.77, 11.25) };
  const destination: MapPoint = { name: 'Duomo', placeId: 'ChIJduomo' };

  it('uses coordinates where there is no place id, and names with ids', () => {
    const link = googleMapsDirectionsUrl({ origin, destination })!;
    expect(read(link.url)).toEqual({
      api: '1',
      origin: '43.77,11.25',
      destination: 'Duomo',
      destination_place_id: 'ChIJduomo',
    });
    expect(link.omittedWaypoints).toBe(0);
  });

  it.each<[TransportOption['mode'], string | undefined]>([
    ['walk', 'walking'],
    ['transit', 'transit'],
    ['drive', 'driving'],
    ['taxi', 'driving'],
    ['bicycle', 'bicycling'],
    ['other', undefined],
  ])('maps %s to travelmode=%s', (mode, expected) => {
    expect(read(googleMapsDirectionsUrl({ origin, destination, mode })!.url).travelmode).toBe(expected);
  });

  it('may leave the origin to the traveler', () => {
    expect(read(googleMapsDirectionsUrl({ destination })!.url)).not.toHaveProperty('origin');
  });

  it('separates waypoints with pipes, and sends ids only when every one has one', () => {
    const withIds = read(
      googleMapsDirectionsUrl({
        destination,
        waypoints: [
          { name: 'A | B', placeId: 'ChIJa' },
          { name: 'Piazza della Signoria, Firenze', placeId: 'ChIJb' },
        ],
      })!.url,
    );
    expect(withIds.waypoints).toBe('A B|Piazza della Signoria, Firenze');
    expect(withIds.waypoint_place_ids).toBe('ChIJa|ChIJb');

    const mixed = read(
      googleMapsDirectionsUrl({
        destination,
        waypoints: [{ name: 'A', placeId: 'ChIJa', coordinates: at(1, 2) }, { name: 'B' }],
      })!.url,
    );
    expect(mixed.waypoints).toBe('1,2|B');
    expect(mixed).not.toHaveProperty('waypoint_place_ids');
  });

  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Stop ${i + 1}` }));

  it('truncates to the documented waypoint limit and says how many were left out', () => {
    expect(GOOGLE_MAPS_MAX_WAYPOINTS).toBe(9);
    expect(GOOGLE_MAPS_MOBILE_MAX_WAYPOINTS).toBe(3);
    for (const [given, maxWaypoints, kept] of [
      [9, undefined, 9],
      [12, undefined, 9],
      [12, 3, 3],
      [12, 50, 9],
      [5, 0, 0],
    ] as const) {
      const link = googleMapsDirectionsUrl({
        destination,
        waypoints: many(given),
        ...(maxWaypoints === undefined ? {} : { maxWaypoints }),
      })!;
      const sent = read(link.url).waypoints?.split('|') ?? [];
      expect(sent).toEqual(many(kept).map((s) => s.name));
      expect(link.omittedWaypoints).toBe(given - kept);
    }
  });

  it('sends no waypoints for transit', () => {
    const link = googleMapsDirectionsUrl({ destination, waypoints: many(2), mode: 'transit' })!;
    expect(read(link.url)).not.toHaveProperty('waypoints');
    expect(link.omittedWaypoints).toBe(2);
  });

  it('counts waypoints with nothing to search for', () => {
    const link = googleMapsDirectionsUrl({ destination, waypoints: [{}, { name: 'B' }] })!;
    expect(read(link.url).waypoints).toBe('B');
    expect(link.omittedWaypoints).toBe(1);
  });

  it('stays within the URL limit with long non-Latin names', () => {
    const long = (i: number) => ({
      name: `${'東京国立博物館'.repeat(20)}${i}`,
      placeId: `ChIJ${'x'.repeat(40)}${i}`,
    });
    const link = googleMapsDirectionsUrl({
      origin: long(0),
      destination: long(10),
      waypoints: Array.from({ length: 9 }, (_, i) => long(i + 1)),
    })!;
    const params = read(link.url);
    const sent = params.waypoints?.split('|').length ?? 0;
    expect(sent + link.omittedWaypoints).toBe(9);
    expect(params.waypoint_place_ids?.split('|').length ?? 0).toBe(sent);
  });

  it('returns null without a usable destination', () => {
    expect(googleMapsDirectionsUrl({ origin, destination: {} })).toBeNull();
    expect(googleMapsDirectionsUrl({ destination: { placeId: 'osm:node/1' } })).toBeNull();
  });
});

describe('activityMapPoint', () => {
  it('needs coordinates or a place', () => {
    expect(activityMapPoint(act('a', '09:00', { location: 'Somewhere' }))).toBeNull();
  });

  it('uses our title for Google places and the open-data name otherwise', () => {
    expect(activityMapPoint(act('a', '09:00', { title: 'Uffizi', place: googleRef }), 'Florence')).toEqual({
      name: 'Uffizi',
      placeId: 'ChIJ_abc-1',
    });
    expect(activityMapPoint(act('a', '09:00', { title: 'Lunch', place: osmRef }), 'Florence')).toEqual({
      name: 'Trattoria Mario, Florence',
    });
  });
});

describe('googleMapsDayRouteUrl', () => {
  const stop = (id: string, lat: number, extra: Partial<Activity> = {}) =>
    act(id, '09:00', { coordinates: at(lat, 11), ...extra });

  it('links the located stops in order and counts the rest', () => {
    const link = googleMapsDayRouteUrl(day([stop('a', 1), act('b', '10:00'), stop('c', 2), stop('d', 3)]))!;
    const params = read(link.url);
    expect(params).toMatchObject({
      origin: '1,11',
      waypoints: '2,11',
      destination: '3,11',
      travelmode: 'walking',
    });
    expect(link).toMatchObject({ skippedStops: 1, omittedWaypoints: 0 });
  });

  it('can start at the hotel and merges consecutive stops at one spot', () => {
    const link = googleMapsDayRouteUrl(day([stop('a', 1), stop('b', 1), stop('c', 2)]), {
      start: { coordinates: at(0, 11) },
    })!;
    expect(read(link.url)).toMatchObject({ origin: '0,11', waypoints: '1,11', destination: '2,11' });
  });

  it('includes places that have no coordinates', () => {
    const link = googleMapsDayRouteUrl(
      day(
        [
          act('a', '09:00', { title: 'Uffizi', place: googleRef }),
          act('b', '10:00', { title: 'Lunch', place: osmRef }),
        ],
        { city: 'Florence' },
      ),
    )!;
    expect(read(link.url)).toMatchObject({
      origin: 'Uffizi',
      origin_place_id: 'ChIJ_abc-1',
      destination: 'Trattoria Mario, Florence',
    });
  });

  it.each<[string, TransportOption['mode'][], string]>([
    ['walks by default', [], 'walking'],
    ['walks a mostly walking day', ['walk', 'transit'], 'walking'],
    ['drives when a hop is by car', ['walk', 'drive'], 'driving'],
    ['drives when a hop is by taxi', ['taxi'], 'driving'],
    ['cycles a cycling day', ['bicycle', 'bicycle', 'walk'], 'bicycling'],
  ])('%s', (_label, modes, expected) => {
    const stops = Array.from({ length: modes.length + 2 }, (_, i) =>
      stop(`s${i}`, i, modes[i] ? { leg: leg(option(modes[i], 5)) } : {}),
    );
    expect(read(googleMapsDayRouteUrl(day(stops))!.url).travelmode).toBe(expected);
  });

  it('honours an explicit mode and waypoint limit', () => {
    const stops = Array.from({ length: 8 }, (_, i) => stop(`s${i}`, i));
    const link = googleMapsDayRouteUrl(day(stops), { mode: 'bicycle', maxWaypoints: 3 })!;
    expect(read(link.url).travelmode).toBe('bicycling');
    expect(link.omittedWaypoints).toBe(3);
  });

  it('handles one stop and none', () => {
    const one = read(googleMapsDayRouteUrl(day([stop('a', 1)]))!.url);
    expect(one.destination).toBe('1,11');
    expect(one).not.toHaveProperty('origin');
    expect(googleMapsDayRouteUrl(day([]))).toBeNull();
    expect(googleMapsDayRouteUrl(day([act('a', '09:00')]), { start: { name: 'Hotel' } })).toBeNull();
  });
});

describe('other maps', () => {
  const colosseum = { name: 'Colosseo (Rome) & co', coordinates: at(41.8902, 12.4922) };

  it('builds Apple Maps links', () => {
    expect(read(appleMapsUrl(colosseum))).toEqual({ ll: '41.8902,12.4922', q: colosseum.name });
    expect(read(appleMapsUrl({ coordinates: at(1, 2) }))).toEqual({ ll: '1,2', q: '1,2' });
    expect(read(appleMapsUrl({ name: 'Louvre' }))).toEqual({ q: 'Louvre' });
    expect(appleMapsUrl({})).toBe('https://maps.apple.com/');
  });

  it('builds OpenStreetMap links', () => {
    expect(openStreetMapUrl({ ...colosseum, placeId: 'osm:way/99' })).toBe(
      'https://www.openstreetmap.org/way/99',
    );
    expect(openStreetMapUrl(colosseum)).toBe(
      'https://www.openstreetmap.org/?mlat=41.8902&mlon=12.4922#map=17/41.8902/12.4922',
    );
    expect(openStreetMapUrl({ name: 'Ponte Vecchio', placeId: 'ChIJx' })).toBe(
      'https://www.openstreetmap.org/search?query=Ponte+Vecchio',
    );
    expect(openStreetMapUrl({})).toBe('https://www.openstreetmap.org/');
  });

  it('builds geo URIs only from coordinates', () => {
    expect(geoUri({ coordinates: at(41.8902, 12.4922) })).toBe('geo:41.8902,12.4922');
    expect(geoUri(colosseum)).toBe('geo:41.8902,12.4922?q=41.8902,12.4922(Colosseo%20Rome%20%26%20co)');
    expect(geoUri({ coordinates: at(1, 2), name: 'A+B' })).toBe('geo:1,2?q=1,2(A%2BB)');
    expect(geoUri({ name: 'Nowhere' })).toBeNull();
  });
});

describe('activity links', () => {
  const uffizi = act('uffizi', '10:00', {
    title: 'Uffizi Gallery',
    place: googleRef,
    coordinates: at(43.7687, 11.2551),
    googleMapsUrl: 'https://llm-invented.example/maps',
  });
  const walkToUffizi = act('coffee', '09:00', {
    type: 'food',
    title: 'Coffee',
    coordinates: at(43.77, 11.25),
    leg: leg(option('walk', 8)),
  });
  const busy = act('busy', '12:00', { type: 'blocked', title: 'Work call' });
  const market = act('market', '13:00', { type: 'shopping', title: 'San Lorenzo market' });
  const meet = act('meet', '15:00', { type: 'custom', title: 'Meet Anna', location: 'Piazza Santo Spirito' });
  const itinerary = trip([[walkToUffizi, uffizi, busy, market, meet]]);

  const maps = (activity: Activity) => read(activityMapsUrl(activity, itinerary)!);

  it('searches by place id, exact coordinates or written place, never by a stored link', () => {
    expect(maps(uffizi)).toEqual({
      api: '1',
      query: 'Uffizi Gallery, Florence',
      query_place_id: 'ChIJ_abc-1',
    });
    expect(maps(walkToUffizi)).toEqual({ api: '1', query: '43.77,11.25' });
    expect(maps(market).query).toBe('San Lorenzo market, Florence');
    expect(maps(meet).query).toBe('Piazza Santo Spirito, Florence');
    expect(activityMapsUrl(busy, itinerary)).toBeNull();
    expect(activityLinks(busy, itinerary)).toEqual([]);
  });

  it('prefers the city of the day over the trip destination', () => {
    const multi = trip([[market]], { destination: 'Rome, Florence' });
    multi.days[0]!.city = 'Florence';
    expect(read(activityMapsUrl(market, multi)!).query).toBe('San Lorenzo market, Florence');
  });

  it('offers directions from the previous stop with the mode of its leg', () => {
    const links = activityLinks(uffizi, itinerary);
    expect(links.map((l) => l.kind)).toEqual(['maps', 'directions']);
    expect(links.every((l) => isSafeHttpUrl(l.url) && !l.url.includes('llm-invented'))).toBe(true);
    expect(read(links[1]!.url)).toMatchObject({
      origin: '43.77,11.25',
      destination: 'Uffizi Gallery',
      destination_place_id: 'ChIJ_abc-1',
      travelmode: 'walking',
    });
    expect(activityLinks(walkToUffizi, itinerary).map((l) => l.kind)).toEqual(['maps']);
  });

  it('looks past stops with no location, without borrowing their leg', () => {
    const directions = read(activityLinks(market, itinerary)[1]!.url);
    expect(directions.origin).toBe('Uffizi Gallery');
    expect(directions).not.toHaveProperty('travelmode');
  });

  it('offers no directions from a stop to itself', () => {
    const lunch = act('lunch', '12:00', { coordinates: uffizi.coordinates! });
    const museum = act('museum', '10:00', { coordinates: uffizi.coordinates! });
    expect(activityLinks(lunch, trip([[museum, lunch]])).map((l) => l.kind)).toEqual(['maps']);
  });

  it('still links a suggestion that is not in the trip yet', () => {
    const extra = act('new', '18:00', { title: 'Piazzale Michelangelo', type: 'nature' });
    expect(activityLinks(extra, itinerary)).toHaveLength(1);
  });
});

describe('booking searches', () => {
  it('searches flights with a plain query', () => {
    const link = flightSearchUrl({
      from: 'London',
      to: 'São Paulo',
      departDate: '2027-04-02',
      returnDate: '2027-04-09',
      adults: 2,
    });
    expect(link).toMatchObject({ provider: 'google_flights', label: 'Search flights to São Paulo' });
    expect(new URL(link.url).pathname).toBe('/travel/flights');
    expect(read(link.url)).toEqual({
      q: 'Flights to São Paulo from London on 2027-04-02 through 2027-04-09 for 2 adults',
    });
  });

  it('leaves out what it does not know or cannot trust', () => {
    const q = (departDate: string, returnDate?: string) =>
      read(flightSearchUrl({ to: 'Tokyo', departDate, ...(returnDate ? { returnDate } : {}), adults: 1 }).url)
        .q;
    expect(q('2027-04-02')).toBe('Flights to Tokyo on 2027-04-02');
    expect(q('2027-02-30', '2027-04-09')).toBe('Flights to Tokyo');
    expect(q('2027-04-02', '2027-04-01')).toBe('Flights to Tokyo on 2027-04-02');
  });

  it('searches stays with dates and party size', () => {
    const link = staySearchUrl({
      destination: 'Kyoto, Japan',
      checkIn: '2027-04-02',
      checkOut: '2027-04-05',
      adults: 3,
      rooms: 2,
    });
    expect(link.provider).toBe('booking');
    expect(link.url.startsWith('https://www.booking.com/searchresults.html?')).toBe(true);
    expect(read(link.url)).toEqual({
      ss: 'Kyoto, Japan',
      checkin: '2027-04-02',
      checkout: '2027-04-05',
      group_adults: '3',
      group_children: '0',
      no_rooms: '2',
    });
  });

  it('omits an impossible stay range and clamps the party', () => {
    const params = read(
      staySearchUrl({
        destination: 'Oslo',
        checkIn: '2027-04-05',
        checkOut: '2027-04-05',
        adults: Number.NaN,
        rooms: 0,
      }).url,
    );
    expect(params).toEqual({ ss: 'Oslo', group_adults: '2', group_children: '0', no_rooms: '1' });
  });

  it('searches tickets without repeating the city or inventing a date parameter', () => {
    const link = activitySearchUrl({ query: 'Colosseum', destination: 'Rome', date: '2027-04-02' });
    expect(link.provider).toBe('getyourguide');
    expect(link.url).toBe('https://www.getyourguide.com/s/?q=Colosseum+Rome');
    expect(read(activitySearchUrl({ query: 'Rome walking tour', destination: 'Rome' }).url).q).toBe(
      'Rome walking tour',
    );
  });

  it('falls back to web searches for reservations and trains', () => {
    const table = restaurantSearchUrl({ name: 'Da Enzo al 29', destination: 'Rome' });
    expect(table).toMatchObject({
      provider: 'google_search',
      label: 'Search reservations for Da Enzo al 29',
    });
    expect(read(table.url).q).toBe('Da Enzo al 29 Rome reservation');
    expect(read(restaurantSearchUrl({ destination: 'Rome' }).url).q).toBe('restaurant reservations Rome');

    const train = trainSearchUrl({ from: 'Roma', to: 'Firenze', date: '2027-04-02' });
    expect(train.url.startsWith('https://www.google.com/search?')).toBe(true);
    expect(read(train.url).q).toBe('trains from Roma to Firenze on 2027-04-02');
    expect(read(trainSearchUrl({ from: 'A', to: 'B', date: 'soon' }).url).q).toBe('trains from A to B');
    expect(read(webSearchUrl('a & b')).q).toBe('a & b');
  });
});
