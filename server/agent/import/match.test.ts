import { describe, expect, it } from 'vitest';
import type { LatLng, PlaceSummary } from '../../../shared/schemas.ts';
import { createTestDeps } from '../../testing.ts';
import type { GeocodeResult, PlacesProvider, PlaceTextSearch } from '../../types.ts';
import { stubPlaces } from './__fixtures__/stubs.ts';
import { matchSeeds, type MatchContext, type Seed } from './match.ts';
import { withRun } from './run.ts';

const signal = new AbortController().signal;
const at = (lat: number, lng: number): LatLng => ({ lat, lng });
const ROME = at(41.8933, 12.4829);
const FLORENCE = at(43.7698, 11.2556);
const VENICE = at(45.4372, 12.3346);
const KYOTO = at(35.0116, 135.7681);

/** What the geocoder knows; everything else is unknown to it. */
const MAP: Record<string, Partial<GeocodeResult> & { location: LatLng }> = {
  Rome: { location: ROME, kind: 'city' },
  Florence: { location: FLORENCE, kind: 'city' },
  Venice: { location: VENICE, kind: 'city' },
  Kyoto: { location: KYOTO, kind: 'city' },
  York: { location: at(53.96, -1.0873), kind: 'city' },
  'New York': { location: at(40.7128, -74.006), kind: 'city' },
  Vienna: { location: at(48.2082, 16.3738), kind: 'city' },
  Tuscany: {
    location: at(43.4586, 11.1389),
    kind: 'region',
    boundingBox: { south: 42.23, west: 9.68, north: 44.48, east: 12.38 },
  },
  Paris: { location: at(48.8534, 2.3488), kind: 'city' },
  'Paris, United States': { name: 'Paris', location: at(33.6609, -95.5555), kind: 'city' },
  'Florence, United States': { name: 'Florence', location: at(34.1954, -79.7626), kind: 'city' },
  USA: {
    name: 'United States',
    location: at(39.7837, -100.4459),
    kind: 'country',
    boundingBox: { south: -14.76, west: -180, north: 71.6, east: 180 },
  },
  // the city table tells no borders
  Toscana: { location: at(43.4167, 11), kind: 'region' },
  Japan: {
    location: at(36.5749, 139.2394),
    kind: 'country',
    boundingBox: { south: 20.21, west: 122.71, north: 45.71, east: 154.2 },
  },
  Fiji: {
    location: at(-18.1239, 179.0122),
    kind: 'country',
    boundingBox: { south: -21.94, west: 172.0, north: -12.26, east: -177.26 },
  },
};

interface Options {
  id?: PlacesProvider['id'];
  content?: PlacesProvider['content'];
}

async function match(
  seeds: Seed[],
  context: MatchContext,
  find: (query: string) => Partial<PlaceSummary>[],
  options: Options = {},
) {
  const { places } = stubPlaces(find, options);
  const searches: PlaceTextSearch[] = [];
  const geocoded: string[] = [];
  const search = places.searchText.bind(places);
  places.searchText = (q) => {
    searches.push(q);
    return search(q);
  };
  const deps = createTestDeps({
    places,
    geocoding: {
      id: 'stub',
      geocode: ({ query }) => {
        geocoded.push(query);
        const known = MAP[query];
        return Promise.resolve(known ? [{ name: query, displayName: query, ...known }] : []);
      },
      reverse: () => Promise.resolve(null),
      timeZone: () => Promise.resolve(null),
    },
  });
  const result = await withRun(deps, signal, 'text', {}, (run) => matchSeeds(run, seeds, context));
  return { ...result, found: result.places.map((p) => p.place?.id), searches, geocoded };
}

/** A world where every search for `name` finds it at `location`. */
const only = (name: string, location: LatLng, extra: Partial<PlaceSummary> = {}) => [
  { name, location, ...extra },
];

describe('where a place may be', () => {
  it('finds places all over a country, and nothing outside it', async () => {
    const japan = { near: at(36.57, 139.24), destinationHint: 'Japan' };
    // the middle of the country is hundreds of kilometers from most of it
    const inari = await match([{ name: 'Fushimi Inari-taisha' }], japan, () =>
      only('Fushimi Inari-taisha', at(34.9671, 135.7727)),
    );
    expect(inari.found).toEqual(['p0']);
    expect(inari.searches[0]).toMatchObject({ query: 'Fushimi Inari-taisha, Japan', near: undefined });
    const kyoto = await match([{ name: 'Kinkaku-ji', city: 'Kyoto' }], japan, () =>
      only('Kinkaku-ji', at(35.0394, 135.7292)),
    );
    expect(kyoto.found).toEqual(['p0']);
    expect(kyoto.searches[0]).toMatchObject({ query: 'Kinkaku-ji, Kyoto', near: KYOTO });
    const vienna = await match([{ name: 'Café Central' }], japan, () =>
      only('Café Central', at(48.2104, 16.3655)),
    );
    expect(vienna.found).toEqual([undefined]);
  });

  it('does not pick one of the many branches in a whole country', async () => {
    const japan = { near: at(36.57, 139.24), destinationHint: 'Japan' };
    const branch = () => only('Ichiran', at(33.593, 130.4046), { types: ['restaurant', 'food'] });
    expect((await match([{ name: 'Ichiran' }], japan, branch)).found).toEqual([undefined]);
    const kyoto = () => only('Ichiran', at(35.0077, 135.7694), { types: ['restaurant', 'food'] });
    expect((await match([{ name: 'Ichiran', city: 'Kyoto' }], japan, kyoto)).found).toEqual(['p0']);
  });

  it('knows the borders of a country that lies on the date line', async () => {
    const fiji = { near: at(-18.12, 179.01), destinationHint: 'Fiji' };
    const find = (location: LatLng) =>
      match([{ name: 'Bouma Falls' }], fiji, () => only('Bouma Falls', location));
    expect((await find(at(-16.82, -179.88))).found).toEqual(['p0']);
    expect((await find(at(-17.6, 177.45))).found).toEqual(['p0']);
    expect((await find(at(-18.0, -150.0))).found).toEqual([undefined]);
  });

  it('finds the places of every city of a trip, not only of the first', async () => {
    const trip = { near: ROME, destinationHint: 'Rome, Florence and Venice' };
    const uffizi = await match([{ name: 'Uffizi Gallery', city: 'Florence' }], trip, () =>
      only('Uffizi Gallery', at(43.7678, 11.2553)),
    );
    expect(uffizi.found).toEqual(['p0']);
    const rialto = await match([{ name: 'Rialto Bridge' }], trip, () =>
      only('Rialto Bridge', at(45.438, 12.336)),
    );
    expect(rialto.found).toEqual(['p0']);
    const elsewhere = await match([{ name: 'Rialto Bridge' }], trip, () => only('Rialto Bridge', at(50, 8)));
    expect(elsewhere.found).toEqual([undefined]);
  });

  it('looks in the town the source names, not in one whose name merely contains it', async () => {
    const trip = { near: at(40.71, -74.0), destinationHint: 'New York' };
    const { found, geocoded } = await match([{ name: 'York Minster', city: 'York' }], trip, () =>
      only('York Minster', at(53.9623, -1.0819)),
    );
    expect(geocoded).toContain('York');
    expect(found).toEqual(['p0']);
  });

  it('prefers the town of that name in the country of the trip', async () => {
    const usa = { near: at(39.78, -100.45), destinationHint: 'USA' };
    const tower: Seed = { name: 'Eiffel Tower', city: 'Paris' };
    const find = (location: LatLng) => match([tower], usa, () => only('Eiffel Tower', location));
    expect((await find(at(33.6331, -95.5236))).found).toEqual(['p0']);
    expect((await find(at(48.8583, 2.2945))).found).toEqual([undefined]);
  });

  it('believes the address of the place when several towns share the name', async () => {
    const usa = { near: at(39.78, -100.45), destinationHint: 'USA' };
    const house: Seed = { name: 'Rosenbaum House', city: 'Florence' };
    const { found } = await match([house], usa, () =>
      only('Rosenbaum House', at(34.7945, -87.6807), { address: 'Riverview Drive, Florence, United States' }),
    );
    expect(found).toEqual(['p0']);
    const abroad = await match([house], usa, () =>
      only('Rosenbaum House', at(43.77, 11.25), { address: 'Via Roma, Florence, Italy' }),
    );
    expect(abroad.found).toEqual([undefined]);
  });

  it('does not take a namesake of the named town for it', async () => {
    const trip = { near: ROME, destinationHint: 'Rome' };
    const { found } = await match([{ name: 'Schönbrunn Palace', city: 'Vienna' }], trip, () =>
      only('Schönbrunn Palace', at(38.9012, -77.2653)),
    );
    expect(found).toEqual([undefined]);
  });

  it.each(['Tuscany', 'Toscana'])('reaches as far as a region does: %s', async (destinationHint) => {
    const trip = { near: at(43.46, 11.14), destinationHint };
    const { found } = await match([{ name: 'Leaning Tower' }], trip, () =>
      only('Leaning Tower', at(43.723, 10.3966), { types: ['bar'] }),
    );
    expect(found).toEqual(['p0']);
  });

  it('trusts the point the trip was planned around over a namesake of its name', async () => {
    const alabama = at(34.7998, -87.6773);
    const trip = { near: alabama, destinationHint: 'Florence' };
    const { found } = await match([{ name: 'Rosenbaum House' }], trip, () =>
      only('Rosenbaum House', at(34.7945, -87.6807)),
    );
    expect(found).toEqual(['p0']);
  });

  it('allows a day trip to a sight, and takes a restaurant that far out for a namesake', async () => {
    const trip = { near: ROME, destinationHint: 'Rome' };
    const orvieto = at(42.7185, 12.1107);
    const sight = await match([{ name: 'Duomo di Orvieto' }], trip, () =>
      only('Duomo di Orvieto', orvieto, { types: ['church'] }),
    );
    expect(sight.found).toEqual(['p0']);
    const lunch = await match([{ name: 'Da Enzo' }], trip, () =>
      only('Da Enzo', orvieto, { types: ['restaurant', 'food'] }),
    );
    expect(lunch.found).toEqual([undefined]);
    const noted = await match([{ name: 'Da Enzo', category: 'food' }], trip, () => only('Da Enzo', orvieto));
    expect(noted.found).toEqual([undefined]);
  });

  it('finds a sight by its name alone, but none of the many restaurants of that name', async () => {
    const sight = await match([{ name: 'Colosseum' }], {}, () =>
      only('Colosseum', at(41.8902, 12.4922), { types: ['attraction'] }),
    );
    expect(sight.found).toEqual(['p0']);
    const any = await match([{ name: 'Da Enzo' }], {}, () =>
      only('Da Enzo', at(50.94, 6.96), { types: ['restaurant', 'food'] }),
    );
    expect(any.found).toEqual([undefined]);
    const said = await match([{ name: 'Da Enzo', city: 'Rome' }], {}, () =>
      only('Da Enzo', at(41.888, 12.4776), { types: ['restaurant', 'food'] }),
    );
    expect(said.found).toEqual(['p0']);
  });
});

describe('places with a pin of their own', () => {
  const pin: Seed = { name: 'Blue Bottle Coffee', location: ROME, precision: 'pin' };
  /** About `m` meters north of the pin. */
  const north = (m: number) => at(ROME.lat + m / 111_195, ROME.lng);

  it('keeps the pin rather than moving to another branch', async () => {
    const near = await match([pin], {}, () => only('Blue Bottle Coffee', north(200)));
    expect(near.found).toEqual(['p0']);
    const branch = await match([pin], {}, () => only('Blue Bottle Coffee', north(1500)));
    expect(branch.places).toEqual([{ name: 'Blue Bottle Coffee', location: ROME }]);
  });

  it('takes the nearer of two with the same name', async () => {
    const { places } = await match([pin], {}, () => [
      { name: 'Blue Bottle Coffee', location: north(400) },
      { name: 'Blue Bottle Coffee', location: north(20) },
    ]);
    expect(places[0]?.place?.id).toBe('p1');
  });

  it('accepts only what is at the pin when no name comes back to compare', async () => {
    const google = { id: 'google', content: 'reference' } as const;
    const home: Seed = { ...pin, name: 'Our apartment' };
    expect((await match([home], {}, () => [{ location: north(300) }], google)).found).toEqual([undefined]);
    expect((await match([home], {}, () => [{ location: north(60) }], google)).found).toEqual(['p0']);
  });

  it('needs no geocoder when every place has one', async () => {
    const { geocoded } = await match([pin], { destinationHint: 'Rome' }, () => []);
    expect(geocoded).toEqual([]);
  });
});

describe('names', () => {
  it('asks in the language of a name that is not in Latin letters', async () => {
    const asked = async (...names: string[]) => {
      const seeds = names.map((name) => ({ name }));
      const { searches } = await match(seeds, { near: KYOTO }, () => []);
      return searches.map((q) => q.languageCode);
    };
    expect(await asked('Kinkaku-ji', '경복궁', 'Эрмитаж', 'Ακρόπολη', 'วัดโพธิ์')).toEqual([
      undefined,
      'ko',
      'ru',
      'el',
      'th',
    ]);
    // characters both write: the rest of the list tells
    expect(await asked('故宫博物院')).toEqual(['zh']);
    expect(await asked('金閣寺', 'ブルーボトルコーヒー')).toEqual(['ja', 'ja']);
  });

  it('looks for a name without what stands in brackets behind it', async () => {
    const { searches, found } = await match([{ name: 'Fushimi Inari (伏見稲荷大社)' }], { near: KYOTO }, () =>
      only('伏見稲荷大社', at(34.9671, 135.7727)),
    );
    expect(searches[0]).toMatchObject({ query: 'Fushimi Inari', localName: '伏見稲荷大社' });
    expect(found).toEqual(['p0']);
  });

  it('keeps what tells one branch from another', async () => {
    const { searches } = await match([{ name: 'Starbucks (Shibuya)', city: 'Kyoto' }], {}, () => []);
    expect(searches[0]?.query).toBe('Starbucks (Shibuya), Kyoto');
  });

  it('does not let a comma in a name pass for a town', async () => {
    const trattoria: Seed = { name: 'Trattoria, da Enzo', city: 'Rome' };
    const { searches } = await match([trattoria], {}, () => []);
    expect(searches[0]?.query).toBe('Trattoria da Enzo, Rome');
  });

  it('trusts a map that compared every name of a place, and answers with another one', async () => {
    const seeds = [{ name: 'Basilica di San Pietro' }];
    const peter = () => only("Saint Peter's Basilica", at(41.9022, 12.4539));
    expect((await match(seeds, { near: ROME }, peter, { id: 'osm' })).found).toEqual(['p0']);
    expect((await match(seeds, { near: ROME }, peter, { id: 'google' })).found).toEqual([undefined]);
  });

  it('spends no search on a spot without a name, and says how many places nobody looked for', async () => {
    const pin = (i: number): Seed => ({
      name: 'Pinned spot',
      unnamed: true,
      location: at(41.9 + i / 1000, 12.5),
      precision: 'pin',
    });
    const seeds = [
      ...Array.from({ length: 10 }, (_, i) => pin(i)),
      ...Array.from({ length: 30 }, (_, i) => ({ name: `Bar ${i}` })),
    ];
    const { searches, untried, places } = await match(seeds, { near: ROME }, () => []);
    expect(searches.map(({ query }) => query)).toEqual(Array.from({ length: 25 }, (_, i) => `Bar ${i}`));
    expect(untried).toBe(5);
    expect(places).toHaveLength(40);
  });

  it('passes on roughly where an unmatched place is, but not as its spot', async () => {
    const seed: Seed = { name: 'Bar Luce', location: at(45.44, 9.2), precision: 'area' };
    const { places } = await match([seed], { near: ROME }, () => []);
    expect(places).toEqual([{ name: 'Bar Luce', around: at(45.44, 9.2) }]);
  });

  it('lists a place once that goes by two names, and two that share a match twice', async () => {
    const same = () => only('Colosseum', at(41.8902, 12.4922), { types: ['attraction'] });
    const twins = await match(
      [{ name: 'Colosseum' }, { name: 'Colosseo', note: 'at dusk' }],
      { near: ROME },
      same,
    );
    expect(twins.places).toMatchObject([{ name: 'Colosseum', note: 'at dusk' }]);
    expect(twins.matched).toBe(1);
    const branches = [{ name: 'Starbucks Shibuya' }, { name: 'Starbucks Shinjuku' }];
    const both = await match(branches, { near: ROME }, () => only('Starbucks', ROME));
    expect(both.places).toHaveLength(2);
  });
});
