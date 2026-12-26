/** Destinations that are more than one well-known city, against a small map of the world. */
import { describe, expect, it } from 'vitest';
import { haversineMeters } from '../../../shared/engine/index.ts';
import type { LatLng } from '../../../shared/schemas.ts';
import type { GeocodeResult, GeocodingProvider, KnowledgeProvider, PlacesProvider } from '../../types.ts';
import { verifyTrip } from './recheck.ts';
import {
  drafts,
  fakePlaces,
  live,
  plan,
  refine,
  scriptedModel,
  spyModel,
  stop,
  stopNamed,
  stopsOf,
  testDeps,
  titlesOf,
} from './testkit.ts';
import { fold } from './text.ts';

interface Town {
  name: string;
  country: string;
  region?: string;
  at: LatLng;
  zone: string;
  kind?: string;
  /** Degrees from the middle to the edge of what the map draws around it. */
  half?: number;
}

/** The first of a name is the best known one. */
const TOWNS: Town[] = [
  { name: 'Rome', country: 'IT', at: { lat: 41.89, lng: 12.48 }, zone: 'Europe/Rome' },
  { name: 'Florence', country: 'IT', at: { lat: 43.78, lng: 11.25 }, zone: 'Europe/Rome' },
  { name: 'Venice', country: 'IT', at: { lat: 45.44, lng: 12.33 }, zone: 'Europe/Rome' },
  { name: 'Bellagio', country: 'IT', at: { lat: 45.98, lng: 9.26 }, zone: 'Europe/Rome' },
  { name: 'Paris', country: 'FR', at: { lat: 48.85, lng: 2.35 }, zone: 'Europe/Paris' },
  { name: 'Paris', region: 'Texas', country: 'US', at: { lat: 33.66, lng: -95.56 }, zone: 'America/Chicago' },
  { name: 'London', country: 'GB', at: { lat: 51.51, lng: -0.13 }, zone: 'Europe/London' },
  { name: 'New York', country: 'US', at: { lat: 40.71, lng: -74.01 }, zone: 'America/New_York' },
  { name: 'San Francisco', country: 'US', at: { lat: 37.77, lng: -122.42 }, zone: 'America/Los_Angeles' },
  // a village that carries the name of a famous lake
  { name: 'Lake Como', country: 'US', at: { lat: 29.48, lng: -81.57 }, zone: 'America/New_York' },
  // the middle of the island is a volcano, 3,700 m high
  {
    name: 'Tenerife',
    country: 'ES',
    at: { lat: 28.29, lng: -16.62 },
    zone: 'Atlantic/Canary',
    kind: 'region',
    half: 0.3,
  },
  { name: 'Puerto de la Cruz', country: 'ES', at: { lat: 28.41, lng: -16.55 }, zone: 'Atlantic/Canary' },
  {
    name: 'United States',
    country: 'US',
    at: { lat: 39.78, lng: -100.45 },
    zone: 'America/Chicago',
    kind: 'country',
    half: 25,
  },
];

const COUNTRY_NAMES: Record<string, string[]> = {
  IT: ['Italy'],
  FR: ['France'],
  US: ['United States', 'USA'],
  GB: ['United Kingdom', 'UK'],
  ES: ['Spain'],
};

const SIGHTS: { name: string; at: LatLng; city: string; country: string; food?: boolean }[] = [
  { name: 'Pantheon', at: { lat: 41.899, lng: 12.477 }, city: 'Rome', country: 'IT' },
  { name: 'Colosseum', at: { lat: 41.89, lng: 12.492 }, city: 'Rome', country: 'IT' },
  { name: 'Pompeii', at: { lat: 40.75, lng: 14.487 }, city: 'Pompei', country: 'IT' },
  { name: 'Uffizi Gallery', at: { lat: 43.768, lng: 11.255 }, city: 'Florence', country: 'IT' },
  { name: 'Ponte Vecchio', at: { lat: 43.768, lng: 11.253 }, city: 'Florence', country: 'IT' },
  { name: 'Trattoria Mario', at: { lat: 43.776, lng: 11.255 }, city: 'Florence', country: 'IT', food: true },
  { name: 'Rialto Bridge', at: { lat: 45.438, lng: 12.336 }, city: 'Venice', country: 'IT' },
  { name: 'Villa Melzi', at: { lat: 45.98, lng: 9.251 }, city: 'Bellagio', country: 'IT' },
  { name: 'Eiffel Tower', at: { lat: 48.858, lng: 2.294 }, city: 'Paris', country: 'FR' },
  { name: 'Louvre Museum', at: { lat: 48.861, lng: 2.338 }, city: 'Paris', country: 'FR' },
  { name: 'Lamar County Museum', at: { lat: 33.643, lng: -95.53 }, city: 'Paris', country: 'US' },
  { name: 'British Museum', at: { lat: 51.519, lng: -0.127 }, city: 'London', country: 'GB' },
  { name: 'Central Park', at: { lat: 40.783, lng: -73.965 }, city: 'New York', country: 'US' },
  { name: 'Statue of Liberty', at: { lat: 40.689, lng: -74.045 }, city: 'New York', country: 'US' },
  { name: 'Coit Tower', at: { lat: 37.802, lng: -122.406 }, city: 'San Francisco', country: 'US' },
  { name: 'Loro Parque', at: { lat: 28.408, lng: -16.564 }, city: 'Puerto de la Cruz', country: 'ES' },
  { name: 'Lago Martiánez', at: { lat: 28.418, lng: -16.542 }, city: 'Puerto de la Cruz', country: 'ES' },
  { name: 'Siam Park', at: { lat: 28.072, lng: -16.726 }, city: 'Adeje', country: 'ES' },
  { name: 'Mirador del Teide', at: { lat: 28.32, lng: -16.58 }, city: 'La Orotava', country: 'ES' },
];

const partsOf = (query: string) => query.split(',').map((part) => fold(part.trim()));
const isWithin = (words: string[], areas: (string | undefined)[]) =>
  words.every((word) => areas.some((area) => area && fold(area) === word));
const nearest = (at: LatLng) =>
  [...TOWNS].sort((a, b) => haversineMeters(a.at, at) - haversineMeters(b.at, at))[0] as Town;

function toResult({ name, region, country, at, kind = 'city', half }: Town): GeocodeResult {
  return {
    name,
    displayName: [name, region, COUNTRY_NAMES[country]?.[0]].filter(Boolean).join(', '),
    location: at,
    countryCode: country,
    kind,
    ...(half
      ? {
          boundingBox: {
            south: at.lat - half,
            north: at.lat + half,
            west: at.lng - half,
            east: at.lng + half,
          },
        }
      : {}),
  };
}

/** Like the open geocoders: the best known town of the name, or the one near the given point. */
const geocoding: GeocodingProvider = {
  id: 'map',
  geocode: ({ query, near, limit = 5 }) => {
    const [name = '', ...context] = partsOf(query);
    const found = TOWNS.filter(
      (town) =>
        fold(town.name) === name && isWithin(context, [town.region, ...(COUNTRY_NAMES[town.country] ?? [])]),
    );
    const far = ({ at }: Town) => (near && haversineMeters(near, at) <= 500_000 ? 0 : 1);
    return Promise.resolve(
      found
        .sort((a, b) => far(a) - far(b))
        .slice(0, limit)
        .map(toResult),
    );
  },
  reverse: ({ location }) => Promise.resolve(toResult(nearest(location))),
  timeZone: (location) => Promise.resolve(nearest(location).zone),
};

/** Like the open places service: by name, close to the point or in the area the query names. */
function places(): PlacesProvider {
  const none = fakePlaces([]);
  const summary = ({ name, at, food, city }: (typeof SIGHTS)[number]) => ({
    provider: 'osm' as const,
    id: `osm:${name}`,
    name,
    location: at,
    address: city,
    types: food ? ['restaurant'] : ['attraction'],
  });
  return {
    ...none,
    id: 'osm',
    searchText: ({ query, near }) => {
      const [name = '', ...context] = partsOf(query);
      return Promise.resolve(
        SIGHTS.filter((sight) => {
          const meters = near ? haversineMeters(near, sight.at) : Infinity;
          const named = isWithin(context, [sight.city, ...(COUNTRY_NAMES[sight.country] ?? [])]);
          return fold(sight.name) === name && (meters <= 150_000 || (context.length > 0 && named));
        }).map(summary),
      );
    },
    getDetails: (id) => {
      const sight = SIGHTS.find((s) => id === `osm:${s.name}`);
      return Promise.resolve(sight ? { ...summary(sight), businessStatus: 'operational' } : null);
    },
  };
}

/** A stop is looked for in the city of its day, unless it names another: "Louvre Museum, Paris". */
type Day = [city: string | null, ...stops: string[]];

function model(days: Day[]) {
  const stops = days.map(([city, ...names]) =>
    names.map((text) => {
      const [name = '', where = city] = text.split(', ');
      return stop(name, {
        type: SIGHTS.find((s) => s.name === name)?.food ? 'food' : 'culture',
        placeQuery: where ? `${name}, ${where}` : null,
      });
    }),
  );
  return spyModel(
    scriptedModel({
      ...drafts(stops),
      'planner.outline': () => ({
        title: 'A scripted trip',
        summary: 'Scripted.',
        proposedBudget: null,
        days: days.map(([city], i) => ({
          dayNumber: i + 1,
          theme: `Theme ${i + 1}`,
          city,
          stops: stops[i] ?? [],
        })),
      }),
    }),
  );
}

async function planDays(destination: string, days: Day[], extra: Record<string, unknown> = {}) {
  const { knowledge, map, ...input } = extra as {
    knowledge?: Partial<KnowledgeProvider>;
    map?: Partial<PlacesProvider>;
  };
  const spy = model(days);
  const weather: LatLng[] = [];
  const areas: unknown[] = [];
  const base = testDeps();
  const deps = testDeps({
    llm: spy.llm,
    geocoding,
    places: { ...places(), ...map },
    knowledge: { ...base.knowledge, summary: () => Promise.resolve(null), ...knowledge },
    weather: {
      ...base.weather,
      getDaily: (q) => {
        weather.push(q.location);
        areas.push(q.area);
        return base.weather.getDaily(q);
      },
    },
  });
  const result = await plan({ destination, durationDays: days.length, ...input }, { deps });
  return { ...result, deps, weather, areas, prompts: spy.prompts };
}

const km = (a: LatLng | undefined, b: LatLng) => (a ? haversineMeters(a, b) / 1000 : Infinity);

function townNamed(name: string | null | undefined, region?: string): Town {
  const found = TOWNS.find((town) => town.name === name && town.region === region);
  if (!found) throw new Error(`no town called ${name}`);
  return found;
}
const rome = townNamed('Rome').at;
const london = townNamed('London').at;

describe('a trip through several places', () => {
  it.each<[string, Day[], string]>([
    [
      'Rome, Florence and Venice',
      [
        ['Rome', 'Pantheon', 'Colosseum'],
        ['Florence', 'Uffizi Gallery', 'Ponte Vecchio', 'Trattoria Mario'],
        ['Venice', 'Rialto Bridge'],
      ],
      'IT',
    ],
    [
      'Paris, London',
      [
        ['Paris', 'Eiffel Tower', 'Louvre Museum'],
        ['London', 'British Museum'],
      ],
      'FR',
    ],
    [
      'Paris, France → London, UK',
      [
        ['Paris', 'Eiffel Tower'],
        ['London', 'British Museum'],
      ],
      'FR',
    ],
    [
      'Italy: Florence & Venice',
      [
        ['Florence', 'Uffizi Gallery', 'Ponte Vecchio'],
        ['Venice', 'Rialto Bridge'],
      ],
      'IT',
    ],
  ])('finds the stops of every day of "%s"', async (destination, days, country) => {
    const { itinerary, changeSummary, warnings } = await planDays(destination, days);
    expect(titlesOf(itinerary).map((titles) => titles.sort())).toEqual(
      days.map(([, ...names]) => names.sort()),
    );
    expect(stopsOf(itinerary).map((a) => a.verification)).toEqual(stopsOf(itinerary).map(() => 'verified'));
    expect(changeSummary).not.toContain('Left out');
    expect(warnings ?? []).toEqual([]);
    expect(itinerary.countryCode).toBe(country);
    // the map, "nearby" and the emergency numbers start in the first city
    const first = townNamed(days[0]?.[0]);
    expect(km(itinerary.center, first.at)).toBeLessThan(1);
    expect(itinerary.timeZone).toBe(first.zone);
  });

  it.each<[string, Day[]]>([
    [
      'most days are spent in the second',
      [
        ['London', 'British Museum'],
        ['Paris', 'Eiffel Tower'],
        ['Paris', 'Louvre Museum'],
      ],
    ],
    ['its days are called after both', [['London and Paris', 'Eiffel Tower, Paris', 'Louvre Museum, Paris']]],
  ])('goes by one of them, not by the sea between them, when %s', async (_, days) => {
    const { itinerary } = await planDays('London and Paris', days);
    expect(km(itinerary.center, townNamed('Paris').at)).toBeLessThan(10);
    expect(itinerary).toMatchObject({ timeZone: 'Europe/Paris', countryCode: 'FR' });
  });

  it('checks a must-see in each of them, and takes the name of a town for the town', async () => {
    const { itinerary, changeSummary } = await planDays(
      'Rome and Florence',
      [
        ['Rome', 'Pantheon'],
        ['Florence', 'Ponte Vecchio'],
      ],
      { mustVisit: 'Uffizi Gallery, Florence' },
    );
    expect(titlesOf(itinerary)[1]).toEqual(expect.arrayContaining(['Ponte Vecchio', 'Uffizi Gallery']));
    expect(stopNamed(itinerary, 'Uffizi Gallery')).toMatchObject({
      verification: 'verified',
      isMandatory: true,
    });
    expect(stopsOf(itinerary).map((a) => a.title)).not.toContain('Florence');
    expect(changeSummary).not.toContain('Left out');
  });

  it('asks for the weather of each city', async () => {
    const { weather } = await planDays('Rome and London', [
      ['Rome', 'Pantheon', 'Colosseum'],
      ['London', 'British Museum'],
    ]);
    expect(weather.some((at) => km(at, rome) < 50)).toBe(true);
    expect(weather.some((at) => km(at, london) < 50)).toBe(true);
    // the middle of the two is a field in France
    expect(weather.every((at) => km(at, rome) < 50 || km(at, london) < 50)).toBe(true);
  });
});

describe('a country', () => {
  it('goes by the cities its days are spent in', async () => {
    const { itinerary, changeSummary } = await planDays(
      'United States',
      [
        ['New York', 'Central Park'],
        ['New York', 'Statue of Liberty'],
        ['San Francisco', 'Coit Tower'],
      ],
      { mustVisit: 'Eiffel Tower' },
    );
    expect(stopNamed(itinerary, 'Central Park').verification).toBe('verified');
    expect(stopNamed(itinerary, 'Coit Tower').verification).toBe('verified');
    expect(km(itinerary.center, townNamed('New York').at)).toBeLessThan(1);
    expect(itinerary).toMatchObject({ timeZone: 'America/New_York', countryCode: 'US', currency: 'USD' });
    // the one in Paris is not in this country
    expect(stopsOf(itinerary).find((a) => a.title === 'Eiffel Tower')?.place).toBeUndefined();
    expect(changeSummary).not.toMatch(/Left out (?:Central Park|Coit Tower)/);
  });
});

describe('an island', () => {
  const tenerife = townNamed('Tenerife');
  const at = (name: string) => SIGHTS.find((sight) => sight.name === name)?.at as LatLng;

  it('goes by where its days are spent, not by the mountain in its middle', async () => {
    const { itinerary, weather, areas } = await planDays('Tenerife', [
      ['Puerto de la Cruz', 'Loro Parque', 'Lago Martiánez'],
      ['Tenerife', 'Siam Park'],
    ]);
    expect(stopsOf(itinerary).map((a) => a.verification)).toEqual(['verified', 'verified', 'verified']);
    // before there is a plan, the weather of the island as a whole
    expect(weather[0]).toEqual(tenerife.at);
    expect(areas).toEqual([toResult(tenerife).boundingBox, undefined]);
    expect(km(itinerary.center, townNamed('Puerto de la Cruz').at)).toBeLessThan(5);
  });

  it.each([
    ['Tenerife', {}],
    ['Tenerife, Spain', {}],
    ['Tenerife', { destinationPlace: { name: 'Tenerife', location: tenerife.at, countryCode: 'ES' } }],
  ])('is not taken for a town when a day is named after it: "%s" %o', async (destination, extra) => {
    const { itinerary, areas } = await planDays(destination, [['Tenerife', 'Siam Park']], extra);
    expect(km(itinerary.center, at('Siam Park'))).toBeLessThan(5);
    expect(areas[0]).toEqual(toResult(tenerife).boundingBox);
  });

  it.each<[string, Day[], Partial<PlacesProvider>]>([
    // its positions may not be kept, so the trip has no better one than that of the island
    ['the map is one whose positions expire', [['Tenerife', 'Mirador del Teide']], { id: 'google' }],
    [
      'no stop could be looked up',
      [['Tenerife', 'Siam Park']],
      { searchText: () => Promise.reject(new Error('down')) },
    ],
  ])('has no weather from its middle when %s', async (_, days, map) => {
    const { itinerary, weather, areas } = await planDays('Tenerife', days, { map });
    expect(itinerary.center).toEqual(tenerife.at);
    const middle = areas.filter((_area, i) => km(weather[i], tenerife.at) < 1);
    expect(middle).toEqual([toResult(tenerife).boundingBox]);
  });

  it('has the weather of a stop, not of the heights between two', async () => {
    const { weather } = await planDays('Tenerife', [['Adeje', 'Loro Parque', 'Siam Park']]);
    expect([at('Loro Parque'), at('Siam Park')]).toContainEqual(weather.at(-1));
  });
});

describe('a single city', () => {
  it('asks for one weather, the same before and after planning', async () => {
    const { weather } = await planDays('Rome', [
      ['Rome', 'Pantheon'],
      ['Rome', 'Colosseum'],
    ]);
    expect(weather).toEqual([rome, rome]);
  });

  it('includes the sights of a day trip, but not a restaurant that far away', async () => {
    const { itinerary, changeSummary } = await planDays('Rome', [
      ['Rome', 'Pantheon', 'Trattoria Mario'],
      ['Pompei', 'Pompeii'],
    ]);
    expect(stopNamed(itinerary, 'Pompeii').verification).toBe('verified');
    expect(stopsOf(itinerary).find((a) => a.title === 'Trattoria Mario')?.place).toBeUndefined();
    expect(changeSummary).not.toContain('Left out Pompeii');
    expect(km(itinerary.center, rome)).toBeLessThan(1);
  });

  it('leaves out a must-see no day can reach, and says so', async () => {
    const reference = { ...places(), content: 'reference' as const };
    const inParis = townNamed('Paris').at;
    const result = await plan(
      { destination: 'United States', durationDays: 1, mustVisit: 'Louvre Museum' },
      {
        deps: testDeps({
          llm: model([['New York', 'Central Park']]).llm,
          geocoding,
          places: {
            ...reference,
            searchText: async (q) =>
              q.query.startsWith('Louvre')
                ? [{ provider: 'osm', id: 'osm:Louvre Museum', name: q.query, location: inParis }]
                : reference.searchText(q),
          },
        }),
      },
    );
    expect(titlesOf(result.itinerary)).toEqual([['Central Park']]);
    expect(result.changeSummary).toContain('Left out Louvre Museum (too far from the rest of the trip).');
  });

  it('is the one the traveler picked on the map, not its famous namesake', async () => {
    const { itinerary, prompts } = await planDays('Paris', [['Paris', 'Lamar County Museum']], {
      destinationPlace: { name: 'Paris', location: townNamed('Paris', 'Texas').at, countryCode: 'US' },
    });
    expect(prompts[0]).toContain('Paris, Texas, United States');
    expect(itinerary.destination).toBe('Paris, Texas, United States');
    expect(stopNamed(itinerary, 'Lamar County Museum').verification).toBe('verified');
    expect(itinerary).toMatchObject({ timeZone: 'America/Chicago', countryCode: 'US' });
    // the famous one keeps the name the traveler gave it
    const famous = await planDays('Paris', [['Paris', 'Eiffel Tower']], {
      destinationPlace: { name: 'Paris', location: { lat: 48.86, lng: 2.34 }, countryCode: 'FR' },
    });
    expect(famous.itinerary.destination).toBe('Paris');
  });
});

describe('a name the map reads as another place', () => {
  const days: Day[] = [['Bellagio', 'Villa Melzi']];

  it('is settled by an encyclopaedia that knows where the famous one is', async () => {
    const { itinerary } = await planDays('Lake Como', days, {
      knowledge: {
        summary: (title: string) =>
          Promise.resolve(
            title === 'Lake Como'
              ? {
                  title,
                  extract: '',
                  url: 'https://en.wikipedia.org/wiki/Lake_Como',
                  location: { lat: 46, lng: 9.26 },
                }
              : null,
          ),
      },
    });
    expect(stopNamed(itinerary, 'Villa Melzi').verification).toBe('verified');
    expect(itinerary).toMatchObject({ timeZone: 'Europe/Rome', countryCode: 'IT' });
  });

  it('is settled by the towns the plan names when nothing else can', async () => {
    const { itinerary, changeSummary } = await planDays('Lake Como', days);
    expect(stopNamed(itinerary, 'Villa Melzi').verification).toBe('verified');
    expect(itinerary).toMatchObject({ timeZone: 'Europe/Rome', countryCode: 'IT' });
    expect(changeSummary).not.toContain('Left out');
  });
});

describe('changing a trip through several places', () => {
  async function trip() {
    const { itinerary, deps } = await planDays('Rome and Florence', [
      ['Rome', 'Pantheon', 'Colosseum'],
      ['Florence', 'Ponte Vecchio'],
    ]);
    const days = itinerary.days.map((day) => (day.dayNumber === 2 ? { ...day, activities: [] } : day));
    return { itinerary: { ...itinerary, days }, deps };
  }

  it('looks for a new stop of an empty day in the city of that day', async () => {
    const { itinerary, deps } = await trip();
    const add = (name: string, type: 'food' | 'culture') => ({
      action: 'add' as const,
      activityId: null,
      dayNumber: 2,
      startTime: '12:30',
      hourAsked: false,
      durationMinutes: null,
      reason: null,
      stop: stop(name, { type, placeQuery: `${name}, Florence` }),
    });
    const llm = scriptedModel({
      'planner.refine': () => ({
        edits: [add('Trattoria Mario', 'food'), add('Uffizi Gallery', 'culture')],
        summary: '',
      }),
    });
    const result = await refine(
      { itinerary, instruction: 'Add lunch and the Uffizi to day 2' },
      { deps: { ...deps, llm } },
    );
    expect(stopNamed(result.itinerary, 'Trattoria Mario').verification).toBe('verified');
    expect(stopNamed(result.itinerary, 'Uffizi Gallery').verification).toBe('verified');
  });

  it('checks a stop without a position in the city of its day', async () => {
    const { itinerary, deps } = await trip();
    const template = stopNamed(itinerary, 'Pantheon');
    const own = { ...template, id: 'own', title: 'Trattoria Mario', type: 'food' as const, time: '13:00' };
    delete own.place;
    delete own.coordinates;
    delete own.verification;
    const days = itinerary.days.map((day) => (day.dayNumber === 2 ? { ...day, activities: [own] } : day));
    const { checks } = await verifyTrip(deps, { itinerary: { ...itinerary, days } }, live());
    const check = checks.find((c) => c.activityId === 'own');
    expect(check).toMatchObject({ verification: 'verified' });
    expect(km(check?.coordinates, townNamed('Florence').at)).toBeLessThan(5);
  });
});
