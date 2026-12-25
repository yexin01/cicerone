import { describe, expect, it, vi } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import { createDefaultProfile } from '../../../shared/profile.ts';
import { sampleItinerary, setupMswServer } from '../../test/msw/server.ts';
import * as api from './endpoints.ts';

setupMswServer();

const profile = createDefaultProfile();
const itinerary = sampleItinerary();
const input = {
  destination: 'Florence',
  startDate: '2026-05-04',
  durationDays: 2,
  travelers: 2,
  interests: ['art'],
  logistics: itinerary.logistics,
};
const waypoint = { location: { lat: 43.77, lng: 11.25 } };
const legs = { legs: [{ id: 'a', origin: waypoint, destination: waypoint }] };
const signals = [{ kind: 'like' as const, at: '2026-05-01T00:00:00Z' }];

type Case = [name: keyof typeof api, call: () => Promise<unknown>, path: string, body?: unknown];

const posts: Case[] = [
  ['generateTrip', () => api.generateTrip({ input }), API_PATHS.tripsGenerate, { input }],
  [
    'refineTrip',
    () => api.refineTrip({ itinerary, instruction: 'slower' }),
    API_PATHS.tripsRefine,
    { itinerary, instruction: 'slower' },
  ],
  ['verifyTrip', () => api.verifyTrip({ itinerary }), API_PATHS.tripsVerify, { itinerary }],
  [
    'getAlternatives',
    () => api.getAlternatives({ itinerary, activityId: 'uffizi', hint: 'indoor' }),
    API_PATHS.tripsAlternatives,
    { itinerary, activityId: 'uffizi', hint: 'indoor' },
  ],
  [
    'parseTrip',
    () => api.parseTrip({ text: '5 days in Lisbon' }),
    API_PATHS.tripsParse,
    { text: '5 days in Lisbon' },
  ],
  ['streamChat', () => api.streamChat({ messages: [] }), API_PATHS.chat, { messages: [] }],
  ['getLegs', () => api.getLegs(legs), API_PATHS.routesLegs, legs],
  [
    'getMatrix',
    () => api.getMatrix({ points: [waypoint, waypoint] }),
    API_PATHS.routesMatrix,
    { points: [waypoint, waypoint] },
  ],
  [
    'importUrl',
    () => api.importUrl({ url: 'https://example.com/a' }),
    API_PATHS.importUrl,
    { url: 'https://example.com/a' },
  ],
  ['importText', () => api.importText({ text: 'notes' }), API_PATHS.importText, { text: 'notes' }],
  [
    'importImage',
    () => api.importImage({ imageBase64: 'aGk=', mimeType: 'image/png' }),
    API_PATHS.importImage,
    { imageBase64: 'aGk=', mimeType: 'image/png' },
  ],
  ['importBooking', () => api.importBooking({ text: 'PNR' }), API_PATHS.importBooking, { text: 'PNR' }],
  [
    'getBrief',
    () => api.getBrief({ destination: 'Florence' }),
    API_PATHS.destinationBrief,
    { destination: 'Florence' },
  ],
  ['getInspiration', () => api.getInspiration({ vibe: 'warm' }), API_PATHS.inspire, { vibe: 'warm' }],
  [
    'learnProfile',
    () => api.learnProfile({ profile, signals }),
    API_PATHS.profileLearn,
    { profile, signals },
  ],
];

const gets: Case[] = [
  ['getHealth', () => api.getHealth(), API_PATHS.health],
  ['getConfig', () => api.getConfig(), API_PATHS.config],
  [
    'autocompletePlaces',
    () => api.autocompletePlaces({ q: 'duo mo', lat: 1, lng: 2, session: 's1' }),
    `${API_PATHS.placesAutocomplete}?q=duo+mo&lat=1&lng=2&session=s1`,
  ],
  [
    'searchPlaces',
    () => api.searchPlaces({ type: 'cafe', lat: 1, lng: 2, openNow: true, limit: 5 }),
    `${API_PATHS.placesSearch}?type=cafe&lat=1&lng=2&openNow=true&limit=5`,
  ],
  [
    'getPlaceDetails',
    () => api.getPlaceDetails({ id: 'osm:node/1', provider: 'osm', name: 'Duomo', forDate: '2026-05-04' }),
    `${API_PATHS.placesDetails}?id=osm%3Anode%2F1&provider=osm&name=Duomo&forDate=2026-05-04`,
  ],
  [
    'getWeather',
    () => api.getWeather({ lat: 43.7, lng: 11.2, start: '2026-05-04', end: '2026-05-05' }),
    `${API_PATHS.weather}?lat=43.7&lng=11.2&start=2026-05-04&end=2026-05-05`,
  ],
  ['getFx', () => api.getFx({ base: 'EUR', quote: 'USD' }), `${API_PATHS.fx}?base=EUR&quote=USD`],
];

const sent = ({ mock }: { mock: { calls: Parameters<typeof fetch>[] } }) => {
  const [url, init] = mock.calls[0]!;
  return {
    url: url as string,
    method: init?.method,
    body: init?.body === undefined ? undefined : (JSON.parse(init.body as string) as unknown),
  };
};

describe('endpoints', () => {
  it.each(posts)('%s posts to its route', async (_name, call, path, body) => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    await expect(call()).resolves.toBeDefined();
    expect(sent(fetch)).toEqual({ url: path, method: 'POST', body });
  });

  it.each(gets)('%s gets its route', async (_name, call, path) => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    await expect(call()).resolves.toBeDefined();
    expect(sent(fetch)).toEqual({ url: path, method: 'GET', body: undefined });
  });

  it('cuts a place name the server would refuse as too long', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    await expect(api.getPlaceDetails({ id: 'osm:node/1', name: 'a'.repeat(250) })).resolves.toBeDefined();
    expect(sent(fetch).url).toBe(`${API_PATHS.placesDetails}?id=osm%3Anode%2F1&name=${'a'.repeat(200)}`);
  });

  it('covers every API route', () => {
    const covered = new Set([...posts, ...gets].map(([, , path]) => path.split('?')[0]));
    covered.add(API_PATHS.placesPhoto);
    expect([...covered].sort()).toEqual(Object.values(API_PATHS).sort());
  });

  it('builds photo URLs within the accepted widths', () => {
    expect(api.placePhotoUrl('places/a b/photos/1')).toBe(
      '/api/places/photo?ref=places%2Fa+b%2Fphotos%2F1&w=640',
    );
    expect(api.placePhotoUrl('x', 10)).toBe('/api/places/photo?ref=x&w=64');
    expect(api.placePhotoUrl('x', 9999.4)).toBe('/api/places/photo?ref=x&w=1600');
  });

  it('returns the final event of a plan stream', async () => {
    const events: string[] = [];
    const result = await api.generateTrip({ input }, { onEvent: (e) => events.push(e.type) });
    expect(result.itinerary.destination).toBe('Florence');
    expect(events.at(-1)).toBe('result');
  });
});
