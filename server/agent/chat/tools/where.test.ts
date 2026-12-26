/** Where the tools look in trips that are not simply "one city": several cities, or a whole country. */
import { describe, expect, it, vi } from 'vitest';
import { act, trip } from '../../../../shared/__fixtures__/builders.ts';
import type { DailyWeather, Itinerary, LatLng } from '../../../../shared/schemas.ts';
import type { GeocodingProvider, WeatherProvider } from '../../../types.ts';
import { chatRequest, harness, romeTrip, stubPlaces, summary } from '../testkit.ts';

const ROME = { lat: 41.89, lng: 12.49 };
const FLORENCE = { lat: 43.77, lng: 11.25 };
const VENICE = { lat: 45.44, lng: 12.33 };
const MIDDLE_OF_ITALY = { lat: 42.8, lng: 12.8 };

/** 2026-05-04 to 05-08: two days in Rome, two in Florence, one in Venice of which nothing is located. */
function italy(overrides: Partial<Itinerary> = {}): Itinerary {
  const itinerary = trip(
    [
      [act('forum', '10:00', { title: 'Roman Forum', coordinates: ROME })],
      [act('walk', '10:00', { title: 'A slow morning' })],
      [act('uffizi', '10:00', { title: 'Uffizi Gallery', coordinates: FLORENCE })],
      [act('market', '10:00', { title: 'A market' })],
      [act('lagoon', '10:00', { title: 'The lagoon' })],
    ],
    { destination: 'Italy', center: MIDDLE_OF_ITALY, ...overrides },
  );
  ['Rome', 'Rome', 'Florence', 'Florence', 'Venice'].forEach((city, i) => {
    const day = itinerary.days[i];
    if (day) day.city = city;
  });
  return itinerary;
}

function setup(itinerary: Itinerary, context: object = {}) {
  const getDaily = vi
    .fn<WeatherProvider['getDaily']>()
    .mockImplementation(({ start }) =>
      Promise.resolve<DailyWeather[]>([
        { date: start, kind: 'forecast', condition: 'clear', tempMaxC: 20, tempMinC: 10 },
      ]),
    );
  const geocode = vi
    .fn<GeocodingProvider['geocode']>()
    .mockImplementation(({ query }) =>
      Promise.resolve(
        query === 'Venice' ? [{ name: 'Venice', displayName: 'Venice', location: VENICE }] : [],
      ),
    );
  const places = stubPlaces({ search: () => [summary('mock:bar', 'Bar')] });
  const h = harness(chatRequest('?', { itinerary, context: { today: '2026-04-01', ...context } }), {
    weather: { getDaily } as never,
    geocoding: { geocode } as never,
    places: places.provider,
  });
  return { ...h, getDaily, geocode, searches: places.searches };
}

const close = ({ lat, lng }: LatLng) => ({
  lat: expect.closeTo(lat, 1) as number,
  lng: expect.closeTo(lng, 1) as number,
});

describe('weather', () => {
  it('asks for each city of a trip on the days spent there', async () => {
    const h = setup(italy());
    const result = await h.call('weather', {});

    expect(h.getDaily.mock.calls.map(([{ location, start, end }]) => ({ location, start, end }))).toEqual([
      { location: close(ROME), start: '2026-05-04', end: '2026-05-05' },
      { location: close(FLORENCE), start: '2026-05-06', end: '2026-05-07' },
      { location: close(VENICE), start: '2026-05-08', end: '2026-05-08' },
    ]);
    expect(result.days).toMatchObject([{ city: 'Rome' }, { city: 'Florence' }, { city: 'Venice' }]);
  });

  it('looks a city up whose stops have no position, instead of asking about home', async () => {
    const h = setup(italy(), { userLocation: { lat: 52.5, lng: 13.4 } });
    await h.call('weather', { date: '2026-05-08' });
    expect(h.getDaily.mock.calls[0]?.[0]).toMatchObject({ location: VENICE, start: '2026-05-08' });
    expect(h.geocode.mock.calls[0]?.[0]).toMatchObject({ query: 'Venice', near: MIDDLE_OF_ITALY });
  });

  it.each([
    ['the trip', {}],
    ['another date', { date: '2026-06-20' }],
  ])('asks about an island where people stay, not on the mountain in its middle, for %s', async (_, args) => {
    const h = setup(trip([[act('free', '10:00')]], { destination: 'Tenerife' }));
    const boundingBox = { south: 28, north: 28.6, west: -16.95, east: -16.1 };
    const location = { lat: 28.29, lng: -16.62 };
    h.geocode.mockResolvedValue([
      { name: 'Tenerife', displayName: 'Tenerife, Spain', kind: 'region', location, boundingBox },
    ]);
    await h.call('weather', args);
    expect(h.getDaily.mock.calls[0]?.[0]).toMatchObject({ location, area: boundingBox });
  });

  it('keeps the weather it got when that of one city fails, and says so', async () => {
    const h = setup(italy());
    h.getDaily.mockRejectedValueOnce(new Error('down'));
    const result = await h.call('weather', {});
    expect(result.days).toHaveLength(2);
    expect(result.incomplete).toBeTypeOf('string');

    h.getDaily.mockRejectedValue(new Error('down'));
    const none = await h.call('weather', { date: '2026-05-06' });
    expect(none).toEqual({ error: expect.any(String) as string });
  });

  it('takes a day in two cities for one of them, not for the fields in between', async () => {
    const itinerary = italy();
    itinerary.days[1]?.activities.push(act('duomo', '18:00', { coordinates: FLORENCE }));
    itinerary.days[1]?.activities.push(act('dinner', '20:00', { coordinates: FLORENCE }));
    itinerary.days[1]!.activities[0]!.coordinates = ROME;
    const h = setup(itinerary);
    await h.call('weather', { date: '2026-05-05' });
    expect(h.getDaily.mock.calls[0]?.[0].location).toEqual(FLORENCE);
  });

  it('asks once for a trip that stays in one city', async () => {
    const h = setup(romeTrip());
    const result = await h.call('weather', {});
    expect(h.getDaily).toHaveBeenCalledOnce();
    expect(result.days).toEqual([expect.not.objectContaining({ city: expect.anything() as string })]);
    expect(h.geocode).not.toHaveBeenCalled();
  });
});

describe('place searches', () => {
  it.each([
    ['the first day, with nothing selected', {}, ROME],
    ['the day of today during the trip', { today: '2026-05-07' }, FLORENCE],
    ['the other days of the city of the selected day', { selectedDayNumber: 4 }, FLORENCE],
    ['the city of the selected day, by its name', { selectedDayNumber: 5 }, VENICE],
  ])('look around %s', async (_where, context, expected) => {
    for (const near of [undefined, 'trip_center']) {
      const h = setup(italy(), context);
      await h.call('lookup_places', { queries: ['ramen'], near });
      expect(h.searches[0]?.near).toEqual(close(expected));
    }
  });

  it('look where the stops are when the destination is a country but the trip stays in one city', async () => {
    const itinerary = romeTrip({ destination: 'Italy', center: MIDDLE_OF_ITALY });
    const h = setup(itinerary);
    await h.call('lookup_places', { queries: ['ramen'] });
    expect(h.searches[0]?.near).toEqual(close(ROME));
  });
});
