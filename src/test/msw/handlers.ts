/**
 * A working answer for every API route. Override one in a test with
 * `server.use(http.post(url(API_PATHS.routesLegs), ...))`.
 */

import { http, HttpResponse } from 'msw/http';
import {
  API_PATHS,
  GenerateRequestSchema,
  LegsRequestSchema,
  RefineRequestSchema,
  VerifyRequestSchema,
} from '../../../shared/api.ts';
import {
  chatStream,
  legsResponse,
  placeDetails,
  placeSummary,
  planStream,
  publicConfig,
  sampleItinerary,
  sseResponse,
  verifyResponse,
  weatherDays,
} from './fixtures.ts';

/** Matches an API path on whatever origin the test environment uses. */
export const url = (path: string) => `*${path}`;

const param = (request: Request, name: string) => new URL(request.url).searchParams.get(name);

const imported = (content: string, type: 'url' | 'text' | 'image') =>
  HttpResponse.json({
    item: {
      id: 'wish-1',
      content,
      type,
      places: [{ name: 'Mercato Centrale', category: 'food', city: 'Florence' }],
    },
    notices: [],
  });

export const handlers = [
  http.get(url(API_PATHS.health), () => HttpResponse.json({ ok: true })),
  http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig())),

  http.post(url(API_PATHS.tripsGenerate), async ({ request }) => {
    const { input } = GenerateRequestSchema.parse(await request.json());
    return sseResponse(planStream(sampleItinerary({ destination: input.destination })));
  }),
  http.post(url(API_PATHS.tripsRefine), async ({ request }) => {
    const { itinerary, instruction } = RefineRequestSchema.parse(await request.json());
    const refined = { ...itinerary, summary: instruction };
    return sseResponse(planStream(refined, { changeSummary: `Done: ${instruction}` }));
  }),
  http.post(url(API_PATHS.tripsVerify), async ({ request }) => {
    const { itinerary } = VerifyRequestSchema.parse(await request.json());
    return HttpResponse.json(verifyResponse(itinerary));
  }),
  http.post(url(API_PATHS.tripsAlternatives), () =>
    HttpResponse.json({
      alternatives: [
        {
          id: 'alt-1',
          summary: 'Visit the Bargello instead',
          ops: [
            {
              op: 'replace_activity',
              activityId: 'uffizi',
              activity: { title: 'Bargello', type: 'culture', durationMinutes: 90 },
            },
          ],
        },
      ],
    }),
  ),
  http.post(url(API_PATHS.tripsParse), () =>
    HttpResponse.json({
      draft: { destination: 'Lisbon', durationDays: 5 },
      missing: ['startDate'],
      questions: ['When would you like to go?'],
    }),
  ),

  http.post(url(API_PATHS.chat), () => sseResponse(chatStream())),

  http.get(url(API_PATHS.placesAutocomplete), ({ request }) =>
    HttpResponse.json({
      suggestions: [{ provider: 'osm', placeId: 'osm:node/1', primaryText: param(request, 'q') ?? '' }],
      provider: 'osm',
    }),
  ),
  http.get(url(API_PATHS.placesSearch), () =>
    HttpResponse.json({ places: [placeSummary()], provider: 'osm' }),
  ),
  http.get(url(API_PATHS.placesDetails), ({ request }) =>
    HttpResponse.json({ place: placeDetails({ id: param(request, 'id') ?? 'osm:node/1' }) }),
  ),
  http.get(url(API_PATHS.placesPhoto), () => new HttpResponse(null, { status: 404 })),

  http.post(url(API_PATHS.routesLegs), async ({ request }) =>
    HttpResponse.json(legsResponse(LegsRequestSchema.parse(await request.json()))),
  ),
  http.post(url(API_PATHS.routesMatrix), () =>
    HttpResponse.json({
      durationsMinutes: [
        [0, 10],
        [10, 0],
      ],
      provider: 'osrm',
    }),
  ),
  http.get(url(API_PATHS.weather), ({ request }) =>
    HttpResponse.json({
      days: weatherDays(param(request, 'start') ?? '', param(request, 'end') ?? ''),
      provider: 'open-meteo',
      attribution: 'Weather data by Open-Meteo.com',
    }),
  ),

  http.post(url(API_PATHS.importUrl), () => imported('https://example.com/guide', 'url')),
  http.post(url(API_PATHS.importText), () => imported('Go to the market', 'text')),
  http.post(url(API_PATHS.importImage), () => imported('photo.jpg', 'image')),
  http.post(url(API_PATHS.importBooking), () =>
    HttpResponse.json({
      logistics: { arrival: { type: 'flight', location: 'FLR', time: '10:40' } },
      destination: 'Florence',
      kind: 'flight',
      found: ['Arrival flight'],
    }),
  ),

  http.post(url(API_PATHS.destinationBrief), () =>
    HttpResponse.json({
      brief: { destination: 'Florence', summary: 'Compact, walkable and full of art.', sources: [] },
    }),
  ),
  http.post(url(API_PATHS.inspire), () =>
    HttpResponse.json({
      ideas: [{ destination: 'Porto', tagline: 'Port and azulejos', why: 'Food and river walks.' }],
    }),
  ),
  http.get(url(API_PATHS.fx), ({ request }) =>
    HttpResponse.json({
      base: param(request, 'base'),
      quote: param(request, 'quote'),
      rate: 1.1,
      date: '2026-05-01',
      provider: 'test',
    }),
  ),
  http.post(url(API_PATHS.profileLearn), () =>
    HttpResponse.json({
      suggestions: [
        {
          id: 'suggestion-1',
          text: 'Enjoys street food',
          kind: 'like',
          source: 'feedback',
          confidence: 0.7,
          createdAt: '2026-05-01T00:00:00.000Z',
        },
      ],
      contradicted: [],
    }),
  ),
];
