/**
 * A stand-in for the internet, loaded into the app's own server process:
 *
 *   node --import ./e2e/live/internet.ts server/node.ts
 *
 * The other browser tests run demo mode, but what visitors use is a model key and open map data. This
 * file answers in the wire formats of those services, so that a browser test can run the real
 * providers. Nothing leaves the machine: a host that is not listed here cannot be reached. The world is
 * the demo gazetteer, and the model says what the demo assistant would say.
 *
 * LIVE_FAULTS names a JSON file, read on every call, that breaks things while the app runs:
 * {"photon.komoot.io": "down", "<model id>": "busy"}. The key "model" stands for all models.
 */
import { readFileSync } from 'node:fs';
import { allMockHandlers } from '../../server/agent/mockRegistry.ts';
import {
  CITIES,
  cityNames,
  findCityInText,
  nearestCity,
  normalizeText,
  type DemoCity,
} from '../../server/providers/geocoding/cities.ts';
import type { MockLlmContext } from '../../server/providers/llm/mock.ts';
import { MODEL_CHAINS } from '../../server/providers/llm/models.ts';
import { DEMO_PLACES } from '../../server/providers/places/gazetteer.ts';
import { haversineMeters } from '../../shared/engine/index.ts';
import type { LatLng } from '../../shared/schemas.ts';

type Fault = 'down' | 'busy';

const answer = (body: unknown, status = 200) => Response.json(body, { status });
const unreachable = (host: string) =>
  new TypeError('fetch failed', { cause: new Error(`ENOTFOUND ${host}`) });

function faultOf(...keys: string[]): Fault | undefined {
  try {
    const table = JSON.parse(readFileSync(process.env.LIVE_FAULTS ?? '', 'utf8')) as Record<string, Fault>;
    return keys.map((key) => table[key]).find(Boolean);
  } catch {
    return undefined; // no file: all is well
  }
}

/* The world: OpenStreetMap as seen by Photon, Nominatim and Overpass --------------------------- */

interface Feature {
  id: number;
  name: string;
  at: LatLng;
  city: DemoCity;
  key: string;
  value: string;
  hours: string;
}

const TAGS: Record<string, [string, string]> = {
  museum: ['tourism', 'museum'],
  art_gallery: ['tourism', 'gallery'],
  historical_landmark: ['historic', 'monument'],
  church: ['amenity', 'place_of_worship'],
  plaza: ['place', 'square'],
  park: ['leisure', 'park'],
  viewpoint: ['tourism', 'viewpoint'],
  restaurant: ['amenity', 'restaurant'],
  cafe: ['amenity', 'cafe'],
  market: ['amenity', 'marketplace'],
  bar: ['amenity', 'bar'],
};
const WEEK = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

const FEATURES: Feature[] = DEMO_PLACES.flatMap((place, index) => {
  const city = CITIES.find((c) => c.key === place.city);
  if (!city) return [];
  const [key, value] = TAGS[place.types[0] ?? ''] ?? ['tourism', 'attraction'];
  const days = WEEK.filter((_, day) => !place.closedDays.includes(day)).join(',');
  const hours = place.hours === 'always' ? '24/7' : `${days} ${place.hours.replaceAll(' ', '')}`;
  return [{ id: 1_000_001 + index, name: place.name, at: place.location, city, key, value, hours }];
});

const words = (text: string): string[] => normalizeText(text).match(/[\p{L}\p{N}]{2,}/gu) ?? [];
const address = (f: Feature) => ({ road: 'Example Street', city: f.city.name, country: f.city.country });

/** Places whose name holds most of the words asked for, in the city that is named or nearest. */
function search(query: string, near: LatLng | undefined, limit: number): Feature[] {
  const city = findCityInText(query) ?? (near && nearestCity(near));
  const known = new Set(city ? [...cityNames(city), city.country].flatMap(words) : []);
  const wanted = words(query).filter((word) => !known.has(word));
  const score = (f: Feature) => {
    const name = words(f.name);
    return wanted.filter((word) => name.includes(word)).length / Math.max(1, wanted.length);
  };
  return FEATURES.filter((f) => (!city || f.city === city) && score(f) >= 0.6)
    .sort((a, b) => score(b) - score(a))
    .slice(0, limit);
}

function photon({ searchParams: query }: URL): Response {
  const text = query.get('q') ?? '';
  const near = query.has('lat')
    ? { lat: Number(query.get('lat')), lng: Number(query.get('lon')) }
    : undefined;
  const feature = (at: LatLng, properties: object) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [at.lng, at.lat] },
    properties,
  });
  const cities = CITIES.flatMap((c, index) =>
    cityNames(c).includes(normalizeText(text.split(',')[0] ?? '').trim())
      ? [
          feature(c.location, {
            osm_type: 'R',
            osm_id: 41_000 + index,
            osm_key: 'place',
            osm_value: 'city',
            type: 'city',
            name: c.name,
            country: c.country,
            countrycode: c.countryCode,
          }),
        ]
      : [],
  );
  const places = search(text, near, Number(query.get('limit') ?? 10)).map((f) =>
    feature(f.at, {
      osm_type: 'N',
      osm_id: f.id,
      osm_key: f.key,
      osm_value: f.value,
      type: 'house',
      name: f.name,
      street: 'Example Street',
      city: f.city.name,
      country: f.city.country,
      countrycode: f.city.countryCode,
    }),
  );
  return answer({ type: 'FeatureCollection', features: cities.length > 0 ? cities : places });
}

function nominatim({ pathname, searchParams: query }: URL): Response {
  const ids = (query.get('osm_ids') ?? '').split(',').map((id) => Number(id.slice(1)));
  const [west = 0, north = 0, east = 0, south = 0] = (query.get('viewbox') ?? '').split(',').map(Number);
  const near = query.has('viewbox') ? { lat: (north + south) / 2, lng: (west + east) / 2 } : undefined;
  const found = pathname.startsWith('/lookup')
    ? FEATURES.filter((f) => ids.includes(f.id))
    : search(query.get('q') ?? '', near, Number(query.get('limit') ?? 10));
  return answer(
    found.map((f) => ({
      osm_type: 'node',
      osm_id: f.id,
      lat: String(f.at.lat),
      lon: String(f.at.lng),
      category: f.key,
      type: f.value,
      addresstype: f.value,
      name: f.name,
      display_name: `${f.name}, ${f.city.name}, ${f.city.country}`,
      address: { ...address(f), country_code: f.city.countryCode.toLowerCase() },
      extratags: { opening_hours: f.hours },
      namedetails: { name: f.name },
    })),
  );
}

function overpass(body: string): Response {
  const query = new URLSearchParams(body).get('data') ?? '';
  const [, radius, lat, lng] = /around:(\d+),(-?[\d.]+),(-?[\d.]+)/.exec(query) ?? [];
  const id = Number(/node\((\d+)\)/.exec(query)?.[1]);
  const at = { lat: Number(lat), lng: Number(lng) };
  const tags = [...query.matchAll(/\["([^"]+)"="([^"]+)"\]/g)].map(([, key, value]) => `${key}=${value}`);
  const found = FEATURES.filter((f) =>
    radius
      ? haversineMeters(at, f.at) <= Number(radius) &&
        (tags.length === 0 || tags.includes(`${f.key}=${f.value}`))
      : f.id === id,
  );
  return answer({
    elements: found.map((f) => ({
      type: 'node',
      id: f.id,
      lat: f.at.lat,
      lon: f.at.lng,
      tags: { name: f.name, [f.key]: f.value, opening_hours: f.hours },
    })),
  });
}

/* Routes, weather, countries ------------------------------------------------------------------- */

const METERS_PER_SECOND: Record<string, number> = { foot: 1.3, bike: 4, car: 7 };

function osrm({ pathname }: URL): Response {
  const [, profile = '', service, list = ''] = /^\/routed-(\w+)\/(\w+)\/v1\/\w+\/(.+)$/.exec(pathname) ?? [];
  const points = list.split(';').map((pair) => {
    const [lng = 0, lat = 0] = pair.split(',').map(Number);
    return { lat, lng };
  });
  const between = (from: LatLng, to: LatLng) => {
    const distance = haversineMeters(from, to) * 1.3;
    return { distance, duration: distance / (METERS_PER_SECOND[profile] ?? 1) };
  };
  if (service === 'table') {
    return answer({
      code: 'Ok',
      durations: points.map((from) => points.map((to) => between(from, to).duration)),
      distances: points.map((from) => points.map((to) => between(from, to).distance)),
    });
  }
  const legs = points.slice(1).map((to, index) => ({
    ...between(points[index] ?? to, to),
    summary: '',
    steps: [{ geometry: '' }],
  }));
  return answer({ code: 'Ok', routes: [{ legs }], waypoints: [] });
}

const DAY_MS = 86_400_000;

function openMeteo({ hostname, pathname, searchParams: query }: URL): Response {
  if (hostname.startsWith('geocoding')) {
    const rows = CITIES.map((c, index) => ({
      id: 3_000_000 + index,
      name: c.name,
      latitude: c.location.lat,
      longitude: c.location.lng,
      country_code: c.countryCode,
      country: c.country,
      feature_code: 'PPLC',
      timezone: c.timeZone,
    }));
    if (pathname.endsWith('/get'))
      return answer(rows.find((row) => row.id === Number(query.get('id'))) ?? {});
    const wanted = normalizeText(query.get('name') ?? '');
    return answer({ results: rows.filter((row) => normalizeText(row.name).startsWith(wanted)) });
  }
  const at = { lat: Number(query.get('latitude')), lng: Number(query.get('longitude')) };
  const today = Math.floor(Date.now() / DAY_MS) * DAY_MS;
  const first = query.has('start_date') ? Date.parse(query.get('start_date') ?? '') : today;
  const last = query.has('end_date') ? Date.parse(query.get('end_date') ?? '') : today + 6 * DAY_MS;
  const time: number[] = [];
  for (let day = first; day <= last; day += DAY_MS) time.push(day / 1000);
  const every = <T>(value: T) => time.map(() => value);
  return answer({
    latitude: at.lat,
    longitude: at.lng,
    timezone: nearestCity(at)?.timeZone ?? 'UTC',
    utc_offset_seconds: 0,
    daily: {
      time,
      weather_code: every(2),
      temperature_2m_max: every(14),
      temperature_2m_min: every(6),
      precipitation_probability_max: every(10),
      precipitation_sum: every(0),
      uv_index_max: every(3),
      sunrise: time.map((day) => day + 7 * 3600),
      sunset: time.map((day) => day + 17 * 3600),
      wind_speed_10m_max: every(12),
    },
  });
}

function wikimedia({ hostname, pathname, searchParams: query }: URL): Response {
  const text = 'A well-known place, described by a stand-in for the encyclopedia.';
  const title = decodeURIComponent(pathname.split('/').at(-1) ?? '').replaceAll('_', ' ');
  if (pathname.includes('/page/summary/')) return answer({ type: 'standard', title, extract: text });
  const page = (query.get('titles') ?? query.get('gsrsearch') ?? 'Example').split('|')[0] ?? '';
  return answer({
    query: {
      search: [{ ns: 0, title: page, pageid: 1 }],
      pages: [{ pageid: 1, ns: 0, title: page, extract: text, fullurl: `https://${hostname}/wiki/${page}` }],
    },
  });
}

function holidays({ pathname }: URL): Response {
  const year = /\d{4}/.exec(pathname)?.[0] ?? '2027';
  const holiday = { localName: 'Capodanno', nationalHoliday: true, global: true, types: ['Public'] };
  return answer([{ ...holiday, date: `${year}-01-01`, name: "New Year's Day", holidayTypes: ['Public'] }]);
}

function exchange({ pathname }: URL): Response {
  const [, base, quote] = /\/rate\/(\w{3})\/(\w{3})/.exec(pathname) ?? [];
  return answer({ date: '2026-12-24', base, quote, rate: 1.1 });
}

/* The model ------------------------------------------------------------------------------------- */

interface Part {
  text?: string;
  functionCall?: { id: string; name: string; args: unknown };
  functionResponse?: { response?: { output?: unknown } };
}
interface ModelRequest {
  systemInstruction?: { parts?: Part[] };
  contents: Array<{ role: 'user' | 'model'; parts?: Part[] }>;
  tools?: Array<{ functionDeclarations?: unknown[] }>;
  toolConfig?: { functionCallingConfig?: { mode?: string } };
  generationConfig?: { responseJsonSchema?: { properties?: object } };
}

const MODELS = [...new Set(Object.values(MODEL_CHAINS).flat())];
const textOf = (parts: Part[] = []) => parts.map((part) => part.text ?? '').join('');
let calls = 0;

/** Which of the app's questions this is, told by the shape of the answer it asks for. */
function purposeOf(request: ModelRequest, system: string): string {
  if (request.tools?.some((tool) => tool.functionDeclarations)) return 'chat.agent';
  const asked = Object.keys(request.generationConfig?.responseJsonSchema?.properties ?? {});
  if (asked.includes('days')) return 'planner.outline';
  if (asked.includes('stops')) return 'planner.day';
  if (asked.includes('edits')) return /repair/i.test(system) ? 'planner.repair' : 'planner.refine';
  if (asked.includes('options')) return 'planner.alternatives';
  if (asked.includes('phrases')) return 'brief.compose';
  if (asked.includes('ideas')) return 'brief.inspire';
  return 'text';
}

/**
 * One turn of the assistant. Its script runs from the start each time and is given the tool results the
 * conversation already holds; the first call that has none is what the model asks for now.
 */
async function assistantTurn(context: MockLlmContext, request: ModelRequest): Promise<Part[]> {
  const script = allMockHandlers.agent?.['chat.agent'];
  if (!script) return [];
  const results = request.contents.flatMap((c) => c.parts ?? []).flatMap((p) => p.functionResponse ?? []);
  const wanted: Part[] = [];
  let text = '';
  let pause = () => {};
  const paused = new Promise<void>((resolve) => (pause = resolve));
  const call = (name: string, args: unknown): Promise<unknown> => {
    const result = results.shift();
    if (result) {
      text = ''; // said in an earlier turn
      return Promise.resolve(result.response?.output ?? result.response);
    }
    wanted.push({ functionCall: { id: `call-${++calls}`, name, args } });
    setTimeout(pause, 5); // calls made side by side belong to one turn
    return new Promise(() => {});
  };
  const run = async () => {
    for await (const delta of script({ ...context, tools: [] }, { call })) text += delta;
  };
  await Promise.race([run(), paused]);
  if (request.toolConfig?.functionCallingConfig?.mode === 'NONE') wanted.length = 0;
  return [...(text ? [{ text }] : []), ...wanted];
}

async function model({ pathname }: URL, body: string): Promise<Response> {
  if (pathname.endsWith('/models')) {
    const supportedGenerationMethods = ['generateContent', 'countTokens'];
    return answer({ models: MODELS.map((id) => ({ name: `models/${id}`, supportedGenerationMethods })) });
  }
  const [, id = '', method] = /\/models\/([^:]+):(\w+)/.exec(pathname) ?? [];
  const failure = (code: number, status: string, message: string) =>
    answer({ error: { code, status, message } }, code);
  if (!MODELS.includes(id)) return failure(404, 'NOT_FOUND', `models/${id} is not found.`);
  if (faultOf('model', id)) return failure(503, 'UNAVAILABLE', 'The model is overloaded.');

  const request = JSON.parse(body) as ModelRequest;
  const system = textOf(request.systemInstruction?.parts);
  const messages = request.contents
    .map(({ role, parts }) => ({ role, text: textOf(parts) }))
    .filter((message) => message.text);
  const prompt = messages.findLast((message) => message.role === 'user')?.text ?? '';
  const purpose = purposeOf(request, system);
  const context: MockLlmContext = { purpose, tier: 'smart', system, prompt, messages, lastUserText: prompt };
  const parts =
    purpose === 'chat.agent'
      ? await assistantTurn(context, request)
      : [
          {
            text:
              purpose === 'text'
                ? 'Nothing out of the ordinary is expected.'
                : JSON.stringify(allMockHandlers.object?.[purpose]?.(context) ?? {}),
          },
        ];
  const reply = {
    candidates: [{ index: 0, content: { role: 'model', parts }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
    modelVersion: id,
  };
  if (method === 'generateContent') return answer(reply);
  return new Response(`data: ${JSON.stringify(reply)}\r\n\r\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

/* ---------------------------------------------------------------------------------------------- */

const HOSTS: Record<string, (url: URL, body: string) => Response | Promise<Response>> = {
  'generativelanguage.googleapis.com': model,
  'photon.komoot.io': photon,
  'nominatim.openstreetmap.org': nominatim,
  'overpass-api.de': (_url, body) => overpass(body),
  'routing.openstreetmap.de': osrm,
  'api.open-meteo.com': openMeteo,
  'archive-api.open-meteo.com': openMeteo,
  'geocoding-api.open-meteo.com': openMeteo,
  'en.wikipedia.org': wikimedia,
  'en.wikivoyage.org': wikimedia,
  'www.wikidata.org': wikimedia,
  'commons.wikimedia.org': wikimedia,
  'nagerholidays.com': holidays,
  'api.frankfurter.dev': exchange,
};

globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const body = await request.text();
  request.signal.throwIfAborted();
  const service = HOSTS[url.hostname];
  const fault = faultOf(url.hostname);
  if (!service || fault === 'down') throw unreachable(url.hostname);
  if (fault === 'busy') return new Response('Too many requests', { status: 429 });
  return service(url, body);
};
