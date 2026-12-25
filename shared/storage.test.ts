import { describe, expect, it } from 'vitest';
import { ItinerarySchema } from './schemas.ts';
import type { Activity, ActivityWarning, Itinerary, PlaceRef, WishlistItem } from './schemas.ts';
import { act, leg, option, trip } from './__fixtures__/builders.ts';
import {
  GOOGLE_COORDINATE_TTL_DAYS,
  hasGoogleContent,
  isGooglePlace,
  knownTimeZone,
  needsRehydration,
  sanitizeForSharing,
  sanitizeForStorage,
} from './storage.ts';

const NOW = '2026-05-01T12:00:00.000Z';
const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.parse(NOW) - ms).toISOString();

const google: PlaceRef = {
  provider: 'google',
  id: 'ChIJ_google',
  name: 'Galleria degli Uffizi',
  address: 'Piazzale degli Uffizi, 6, Firenze',
};
const osm: PlaceRef = { provider: 'osm', id: 'osm:way/1', name: 'Uffizi', address: 'Piazzale 6' };
const spot = { lat: 43.7678, lng: 11.2553 };

const warning = (code: ActivityWarning['code']): ActivityWarning => ({
  code,
  message: `${code} message`,
  severity: 'warn',
});

const clean = (itinerary: Itinerary) => sanitizeForStorage(itinerary, { now: NOW });
const firstStop = (itinerary: Itinerary): Activity => itinerary.days[0]!.activities[0]!;
const stop = (overrides: Partial<Activity>, tripOverrides: Partial<Itinerary> = {}) =>
  firstStop(clean(trip([[act('a', '09:00', overrides)]], { verifiedAt: NOW, ...tripOverrides })));

describe('isGooglePlace', () => {
  it.each([
    [google, true],
    [osm, false],
    [{ provider: 'mock', id: 'm' } as const, false],
    [undefined, false],
  ])('%o -> %s', (ref, expected) => {
    expect(isGooglePlace(ref)).toBe(expected);
  });
});

describe('hasGoogleContent', () => {
  const stay = (place: PlaceRef) => ({
    ...trip([]).logistics,
    accommodation: { name: '', address: '', place },
  });
  const wish = (place: PlaceRef): WishlistItem => ({
    id: 'w',
    content: 'x',
    type: 'text',
    places: [{ name: 'X', place: { ...place, name: 'X' } }],
  });

  it.each<[string, Itinerary, boolean]>([
    ['an empty trip', trip([]), false],
    ['open data only', trip([[act('a', '09:00', { place: osm, coordinates: spot })]]), false],
    ['a Google place', trip([[act('a', '09:00', { place: google })]]), true],
    [
      'a Google route',
      trip([[act('a', '09:00', { leg: leg(option('walk', 5, { source: 'google' })) })]]),
      true,
    ],
    [
      'a Google photo',
      trip([[act('a', '09:00', { imageUrl: 'https://lh3.googleusercontent.com/p/abc' })]]),
      true,
    ],
    ['a Google cover', trip([], { coverImageUrl: '/api/places/photo?ref=places/a/photos/b' }), true],
    ['a Google hotel', trip([], { logistics: stay(google) }), true],
    ['a Google wishlist place', trip([], { wishlist: [wish(google)] }), true],
    ['an OSM wishlist place', trip([], { wishlist: [wish(osm)] }), false],
  ])('%s', (_label, itinerary, expected) => {
    expect(hasGoogleContent(itinerary)).toBe(expected);
  });
});

describe('sanitizeForStorage: travel legs', () => {
  const googleWalk = option('walk', 7, { source: 'google', polyline: 'abc' });
  const googleTransit = option('transit', 12, { source: 'google' });
  const estimateTaxi = option('taxi', 6, { source: 'estimate', cost: 12 });
  const osrmDrive = option('drive', 5, { source: 'osrm' });

  it('drops the whole leg when only Google options were in it, chosen or not', () => {
    expect(stop({ leg: leg(googleWalk, googleTransit) })).not.toHaveProperty('leg');
    expect(stop({ leg: { ...leg(googleWalk), selectedOptionId: 'walk' } })).not.toHaveProperty('leg');
  });

  it('drops a leg that mixes Google options with others, so the full set is fetched again', () => {
    const mixed = stop({
      leg: { options: [googleWalk, estimateTaxi, osrmDrive], selectedOptionId: 'taxi', computedAt: NOW },
    });
    expect(mixed).not.toHaveProperty('leg');
  });

  it('keeps the mode the traveler chose, and nothing else, when the options cannot be stored', () => {
    const chosen = stop({
      leg: { options: [googleWalk, googleTransit], selectedOptionId: 'transit', preferredMode: 'transit' },
    });
    expect(chosen.leg).toEqual({ options: [], preferredMode: 'transit' });
    const reopened = trip([[{ ...chosen, coordinates: spot }, act('b', '10:00', { coordinates: spot })]]);
    expect(needsRehydration(reopened, NOW).legs).toBe(true);
  });

  it('leaves legs without Google options exactly as they were, even empty ones', () => {
    for (const kept of [
      { options: [estimateTaxi], selectedOptionId: 'gone' },
      { options: [estimateTaxi, osrmDrive], selectedOptionId: 'taxi', preferredMode: 'taxi' as const },
      { options: [] },
    ]) {
      expect(stop({ leg: kept }).leg).toEqual(kept);
    }
  });
});

describe('sanitizeForStorage: warnings', () => {
  const all: ActivityWarning[] = [
    warning('closed'),
    warning('hours_unknown'),
    warning('weather'),
    warning('booking_recommended'),
    warning('tight_connection'),
  ];
  const codes = (activity: Activity) => activity.warnings?.map((w) => w.code);

  it('drops opening-hour verdicts on Google places only', () => {
    expect(codes(stop({ place: google, warnings: all }))).toEqual([
      'weather',
      'booking_recommended',
      'tight_connection',
    ]);
    expect(codes(stop({ place: osm, warnings: all }))).toEqual(all.map((w) => w.code));
    expect(codes(stop({ warnings: all }))).toEqual(all.map((w) => w.code));
    expect(stop({ place: google, warnings: [warning('closed')] })).not.toHaveProperty('warnings');
  });

  it('drops messages quoting a Google travel time from the stop that leg leads to', () => {
    const run = (source: 'google' | 'estimate') =>
      clean(
        trip([
          [
            act('a', '09:00', { leg: leg(option('walk', 25, { source })) }),
            act('b', '10:00', {
              warnings: [
                warning('tight_connection'),
                warning('far_from_previous'),
                warning('locked_conflict'),
                warning('overlap'),
              ],
            }),
            act('c', '11:00', { warnings: [warning('tight_connection')] }),
          ],
        ]),
      ).days[0]!.activities;

    const [, fromGoogle, unrelated] = run('google');
    expect(codes(fromGoogle!)).toEqual(['overlap']);
    expect(codes(unrelated!)).toEqual(['tight_connection']);
    expect(codes(run('estimate')[1]!)).toHaveLength(4);
  });
});

describe('sanitizeForStorage: images and view-time fields', () => {
  it.each([
    'https://lh3.googleusercontent.com/places/abc=s1600',
    'https://lh5.ggpht.com/x.jpg',
    'https://maps.googleapis.com/maps/api/place/photo?x=1',
    'https://places.googleapis.com/v1/places/a/photos/b/media',
    'https://encrypted-tbn0.gstatic.com/images?q=1',
    'https://www.google.it/images/x.png',
    'https://maps.google.co.uk/x.png',
    '//lh3.googleusercontent.com/p/abc',
    '/api/places/photo?ref=places%2FChIJ%2Fphotos%2FAel&w=640',
    'https://cicerone.example/api/places/photo?ref=places/a/photos/b',
    '/api/places/photo?ref=AelY_opaque',
  ])('drops %s', (imageUrl) => {
    expect(stop({ imageUrl })).not.toHaveProperty('imageUrl');
    expect(clean(trip([], { coverImageUrl: imageUrl }))).not.toHaveProperty('coverImageUrl');
  });

  it.each([
    'https://upload.wikimedia.org/wikipedia/commons/thumb/a.jpg',
    'https://images.example.com/google.com/x.jpg',
    'https://google.com.evil.example/x.jpg',
    'https://notgoogle.com/x.jpg',
    '/api/places/photo?ref=mock:1',
    '/api/places/photo?ref=wikimedia:File.jpg',
    '/covers/florence.jpg',
    'data:image/png;base64,AAAA',
  ])('keeps %s', (imageUrl) => {
    expect(stop({ imageUrl }).imageUrl).toBe(imageUrl);
  });

  it('reduces a Google place to its id and drops its stored Maps link', () => {
    const url = 'https://maps.google.com/?cid=123';
    const result = stop({ place: google, coordinates: spot, googleMapsUrl: url, location: 'Old town' });
    expect(result.place).toEqual({ provider: 'google', id: 'ChIJ_google' });
    expect(result).not.toHaveProperty('googleMapsUrl');
    expect(result.location).toBe('Old town');

    const open = stop({ place: osm, googleMapsUrl: url });
    expect(open.place).toEqual(osm);
    expect(open.googleMapsUrl).toBe(url);
  });

  it('keeps only our own label and fresh coordinates of Google wishlist places', () => {
    const item = (createdAt: string): WishlistItem => ({
      id: 'w',
      content: 'https://blog.example/florence',
      type: 'url',
      createdAt,
      source: { thumbnailUrl: 'https://lh5.googleusercontent.com/thumb', title: 'Ten things' },
      places: [
        {
          name: 'The Uffizi (from the blog)',
          place: {
            provider: 'google',
            id: 'ChIJ_1',
            name: 'Galleria degli Uffizi',
            address: 'Piazzale 6',
            location: spot,
            rating: 4.7,
            userRatingCount: 90000,
            openNow: true,
            blurb: 'Famous museum',
            photo: { url: '/api/places/photo?ref=places/a/photos/b' },
          },
        },
        {
          name: 'Market',
          place: {
            provider: 'osm',
            id: 'osm:node/2',
            name: 'Mercato',
            rating: 4,
            photo: { url: 'https://lh3.googleusercontent.com/x' },
          },
        },
      ],
    });
    const run = (createdAt: string) => clean(trip([], { wishlist: [item(createdAt)] })).wishlist[0]!;

    const fresh = run(ago(DAY));
    expect(fresh.places![0]!.place).toEqual({
      provider: 'google',
      id: 'ChIJ_1',
      name: 'The Uffizi (from the blog)',
      location: spot,
    });
    expect(fresh.places![1]!.place).toEqual({
      provider: 'osm',
      id: 'osm:node/2',
      name: 'Mercato',
      rating: 4,
    });
    expect(fresh.source).toEqual({ title: 'Ten things' });
    expect(run(ago(31 * DAY)).places![0]!.place).not.toHaveProperty('location');
  });
});

describe('sanitizeForStorage: coordinate expiry', () => {
  const ttl = GOOGLE_COORDINATE_TTL_DAYS * DAY;
  const kept = (verifiedAt: string | undefined, now = NOW) =>
    firstStop(
      sanitizeForStorage(
        trip([[act('a', '09:00', { place: google, coordinates: spot, verification: 'verified' })]], {
          ...(verifiedAt === undefined ? {} : { verifiedAt }),
        }),
        { now },
      ),
    );

  it.each<[string, string | undefined, boolean]>([
    ['verified just now', NOW, true],
    ['29 days old', ago(29 * DAY), true],
    ['exactly 30 days old', ago(ttl), true],
    ['one millisecond past 30 days', ago(ttl + 1), false],
    ['a year old', ago(365 * DAY), false],
    ['never verified', undefined, false],
    ['an unreadable timestamp', 'yesterday', false],
    ['slightly ahead (clock skew)', ago(-60_000), true],
    ['far in the future', ago(-40 * DAY), false],
  ])('%s', (_label, verifiedAt, expected) => {
    const result = kept(verifiedAt);
    expect('coordinates' in result).toBe(expected);
    // The durable parts stay whatever the age.
    expect(result.place).toEqual({ provider: 'google', id: 'ChIJ_google' });
    expect(result.verification).toBe('verified');
  });

  it('expires when the current time is unreadable', () => {
    expect(kept(NOW, 'not a date')).not.toHaveProperty('coordinates');
  });

  it('applies to the accommodation as well', () => {
    const logistics = {
      ...trip([]).logistics,
      accommodation: { name: 'Our flat', address: 'Via Roma 1', coordinates: spot, place: google },
    };
    const old = clean(trip([], { logistics, verifiedAt: ago(31 * DAY) })).logistics.accommodation;
    expect(old).toEqual({
      name: 'Our flat',
      address: 'Via Roma 1',
      place: { provider: 'google', id: 'ChIJ_google' },
    });
    expect(clean(trip([], { logistics, verifiedAt: NOW })).logistics.accommodation.coordinates).toEqual(spot);
  });

  it('never expires coordinates of other providers', () => {
    const activity = stop({ place: osm, coordinates: spot }, { verifiedAt: ago(400 * DAY) });
    expect(activity.coordinates).toEqual(spot);
  });
});

/** A trip with something of every provider in it. */
function mixedTrip(): Itinerary {
  return trip(
    [
      [
        act('g', '09:00', {
          place: google,
          coordinates: spot,
          googleMapsUrl: 'https://maps.google.com/?cid=1',
          imageUrl: 'https://lh3.googleusercontent.com/x',
          leg: {
            options: [option('walk', 9, { source: 'google' }), option('taxi', 4)],
            selectedOptionId: 'walk',
          },
          warnings: [warning('closed'), warning('weather')],
        }),
        act('o', '11:00', { place: osm, coordinates: spot, warnings: [warning('tight_connection')] }),
      ],
      [],
    ],
    { verifiedAt: ago(45 * DAY), coverImageUrl: 'https://lh3.googleusercontent.com/cover' },
  );
}

describe('sanitizeForStorage: guarantees', () => {
  it('is idempotent, keeps the input intact and returns a valid itinerary', () => {
    const input = mixedTrip();
    const before = JSON.stringify(input);
    const once = clean(input);
    expect(JSON.stringify(input)).toBe(before);
    expect(once).not.toBe(input);
    expect(clean(once)).toEqual(once);
    expect(ItinerarySchema.parse(once)).toEqual(once);
    expect(JSON.stringify(once)).not.toMatch(/googleusercontent|Galleria|cid=1/);
  });

  it('leaves data without Google content byte for byte untouched', () => {
    const input = trip(
      [
        [
          act('a', '09:00', {
            place: osm,
            coordinates: spot,
            imageUrl: 'https://upload.wikimedia.org/a.jpg',
            googleMapsUrl: 'https://www.google.com/maps/search/?api=1&query=Uffizi',
            userNotes: 'Bring the tickets',
            actualCost: 12,
            estimatedCost: 10,
            warnings: [warning('closed'), warning('tight_connection')],
            leg: { options: [option('walk', 9, { source: 'osrm', polyline: 'xyz' })], computedAt: NOW },
          }),
        ],
      ],
      { verifiedAt: ago(100 * DAY), notes: 'Honeymoon' },
    );
    expect(JSON.stringify(clean(input))).toBe(JSON.stringify(input));
    expect(clean(input).days[0]).not.toBe(input.days[0]);
  });

  it('copes with empty and legacy trips', () => {
    expect(() => clean(trip([]))).not.toThrow();
    const legacy = stop({ transportToNext: 'Take the funicular', selectedTransport: 'Walk: 5m' });
    expect(legacy.transportToNext).toBe('Take the funicular');
  });
});

describe('sanitizeForSharing', () => {
  it('drops Google coordinates however fresh they are', () => {
    const input = trip(
      [[act('a', '09:00', { place: google, coordinates: spot }), act('b', '10:00', { coordinates: spot })]],
      { verifiedAt: new Date().toISOString() },
    );
    const [first, second] = sanitizeForSharing(input).days[0]!.activities;
    expect(first).not.toHaveProperty('coordinates');
    expect(second!.coordinates).toEqual(spot);
  });
});

describe('needsRehydration', () => {
  const walk = leg(option('walk', 5));
  const needs = (itinerary: Itinerary, now = NOW) => needsRehydration(itinerary, now);
  const day = (...activities: Activity[]) => trip([activities]);

  it.each<[string, Itinerary, boolean]>([
    [
      'two located stops without a leg',
      day(act('a', '09:00', { coordinates: spot }), act('b', '10:00', { coordinates: spot })),
      true,
    ],
    [
      'an empty leg',
      day(
        act('a', '09:00', { coordinates: spot, leg: { options: [] } }),
        act('b', '10:00', { coordinates: spot }),
      ),
      true,
    ],
    [
      'Google places still without coordinates',
      day(act('a', '09:00', { place: google }), act('b', '10:00', { place: google })),
      true,
    ],
    [
      'a leg in place',
      day(act('a', '09:00', { coordinates: spot, leg: walk }), act('b', '10:00', { coordinates: spot })),
      false,
    ],
    ['an unlocated neighbour', day(act('a', '09:00', { coordinates: spot }), act('b', '10:00')), false],
    ['a single stop', day(act('a', '09:00', { coordinates: spot })), false],
    [
      'stops on different days',
      trip([[act('a', '09:00', { coordinates: spot })], [act('b', '09:00', { coordinates: spot })]]),
      false,
    ],
  ])('legs: %s', (_label, itinerary, expected) => {
    expect(needs(itinerary).legs).toBe(expected);
  });

  it('asks for coordinates of Google places only', () => {
    expect(needs(day(act('a', '09:00', { place: google }))).coordinates).toBe(true);
    expect(needs(day(act('a', '09:00', { place: google, coordinates: spot }))).coordinates).toBe(false);
    expect(needs(day(act('a', '09:00', { place: osm }))).coordinates).toBe(false);
    const logistics = { ...trip([]).logistics, accommodation: { name: '', address: '', place: google } };
    expect(needs(trip([], { logistics })).coordinates).toBe(true);
  });

  it.each<[string, string | undefined, boolean]>([
    ['never verified', undefined, true],
    ['verified today', NOW, false],
    ['exactly 7 days ago', ago(7 * DAY), false],
    ['just over 7 days ago', ago(7 * DAY + 1), true],
    ['unreadable', 'soon', true],
  ])('verification of an upcoming trip: %s', (_label, verifiedAt, expected) => {
    const itinerary = trip([[act('a', '09:00')]], verifiedAt === undefined ? {} : { verifiedAt });
    expect(needs(itinerary).verification).toBe(expected);
  });

  it.each([
    // The trip's last day is 4 May; this instant is already the 5th in Rome.
    ['Europe/Rome', false],
    ['America/New_York', true],
    ['Not/AZone', true],
    [undefined, true],
  ])('stops verifying once the trip is over in %s', (timeZone, expected) => {
    const itinerary = trip([[act('a', '09:00')]], timeZone === undefined ? {} : { timeZone });
    expect(needs(itinerary, '2026-05-04T23:30:00Z').verification).toBe(expected);
  });

  it('dates a trip without days from its start and length', () => {
    const itinerary = trip([], { startDate: '2026-04-01', durationDays: 3 });
    expect(needs(itinerary, '2026-04-03T10:00:00Z').verification).toBe(true);
    expect(needs(itinerary, '2026-04-04T10:00:00Z').verification).toBe(false);
  });

  it('reports what a sanitized old trip lost', () => {
    const input = trip(
      [
        [
          act('a', '09:00', {
            place: google,
            coordinates: spot,
            leg: leg(option('walk', 5, { source: 'google' })),
          }),
          act('b', '10:00', { place: google, coordinates: spot }),
        ],
      ],
      { verifiedAt: ago(40 * DAY) },
    );
    expect(needs(input)).toEqual({ legs: false, coordinates: false, verification: true });
    expect(needs(clean(input))).toEqual({ legs: true, coordinates: true, verification: true });
  });

  it('does not throw on an unreadable clock', () => {
    expect(() => needs(mixedTrip(), '')).not.toThrow();
  });
});

describe('knownTimeZone', () => {
  it.each(['Europe/Rome', 'America/Argentina/Buenos_Aires', 'Etc/GMT+5', 'UTC'])('accepts %s', (zone) => {
    expect(knownTimeZone(zone)).toBe(zone);
  });
  it.each(['', 'Mars/Olympus', '+01:00', 'Europe/Rome\r\nX:1', undefined])('rejects %j', (zone) => {
    expect(knownTimeZone(zone)).toBeUndefined();
  });
});
