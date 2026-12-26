import { describe, expect, it } from 'vitest';
import type { PlaceSummary } from '../../../shared/schemas.ts';
import { createTestDeps } from '../../testing.ts';
import type { GeocodeResult, GeocodingProvider } from '../../types.ts';
import { stubPlaces } from '../import/__fixtures__/stubs.ts';
import { findStay, type StayWords } from './stay.ts';

const at = (lat: number, lng = 12.49) => ({ lat, lng });
const spot = (
  displayName: string,
  lat: number,
  kind = 'address',
  lng = 12.49,
  postcode?: string,
): GeocodeResult => ({
  name: displayName.split(',')[0] ?? '',
  displayName,
  location: at(lat, lng),
  kind,
  postcode,
});
/** One of the many main streets of Berlin. */
const mainStreet = (lat: number, lng: number, postcode?: string) =>
  spot('Hauptstraße 5, Berlin, Germany', lat, 'address', lng, postcode);
const [SCHÖNEBERG, ROSENTHAL] = [mainStreet(52.489, 13.36, '10827'), mainStreet(52.6, 13.38, '13158')];

const ROME = spot('Rome, Lazio, Italy', 41.9, 'city');
const MAP: Record<string, GeocodeResult[]> = {
  Rome: [ROME],
  Roma: [ROME],
  Trastevere: [spot('Trastevere, Rome, Lazio, Italy', 41.885, 'city')],
  Lucca: [spot('Lucca, Tuscany, Italy', 43.84, 'city', 10.5)],
  Madrid: [spot('Madrid, Spain', 40.42, 'city', -3.7)],
  'near Termini station': [spot('Termini Station, Rome, Lazio, Italy', 41.901, 'poi')],
  'Via Sistina 4, Rome': [
    spot('Via Sistina 4, Frascati, Lazio, Italy', 41.81),
    spot('Via Sistina, Rome, Lazio, Italy', 41.91, 'street'),
    spot('Via Sistina 4, Rome, Lazio, Italy', 41.905),
  ],
  'Via Sistina 9, Rome': [spot('Via Sistina 4, Rome, Lazio, Italy', 41.905)],
  'Via Sistina 7, Rome': [spot('Via Margutta 7, Rome, Lazio, Italy', 41.91)],
  'Via Goffredo Mameli 9, Trastevere': [spot('Via Goffredo Mameli 9, Rome, Lazio, Italy', 41.884)],
  'Via Roma 12, Lucca': [spot('Via Roma 12, Lucca, Tuscany, Italy', 43.843, 'address', 10.5)],
  'Via Roma 12, Rome': [spot('Via Roma 12, Rome, Lazio, Italy', 41.95)],
  'Calle Mayor 5, Madrid': [spot('Calle Mayor 5, Madrid, Spain', 40.416, 'address', -3.7)],
  'Calle Alta 5, Madrid': [spot('Calle Mayor 5, Madrid, Spain', 40.416, 'address', -3.7)],
  'Calle Madrid 5, Madrid': [spot('Calle Mayor 5, Madrid, Spain', 40.416, 'address', -3.7)],
  Berlin: [spot('Berlin, Germany', 52.517, 'city', 13.389)],
  'Hauptstraße 5, Berlin': [SCHÖNEBERG, ROSENTHAL],
  'Hauptstraße 5 10999, Berlin': [SCHÖNEBERG],
  'Hauptstraße 7, Berlin': [mainStreet(52.489, 13.36), mainStreet(52.4895, 13.3605)].map((door) => ({
    ...door,
    displayName: 'Hauptstraße 7, Berlin, Germany',
  })),
  Tuscany: [spot('Tuscany, Italy', 43.45, 'region', 11.2)],
  'Via Roma 5, Tuscany': [
    spot('Via Roma 5, Siena, Tuscany, Italy', 43.31, 'address', 11.33),
    spot('Via Roma 5, Lucca, Tuscany, Italy', 43.84, 'address', 10.5),
  ],
  'Via del Pozzo 7, Tuscany': [spot('Via del Pozzo 7, Lucca, Tuscany, Italy', 43.84, 'address', 10.5)],
  'New York': [spot('New York, United States', 40.75, 'city', -73.98)],
  '350 5th Ave 10118, New York': [
    spot('350 Park Avenue, New York, United States', 40.758, 'address', -73.973),
    spot('350 5th Avenue, New York, United States', 40.748, 'address', -73.985),
  ],
};

async function find(
  stay: StayWords,
  found: Partial<PlaceSummary>[] = [],
  {
    destination = 'Rome',
    ...options
  }: { destination?: string; id?: 'google' | 'osm'; content?: 'reference' } = {},
) {
  const { places, queries } = stubPlaces(() => found, options);
  const asked: string[] = [];
  const geocode: GeocodingProvider['geocode'] = ({ query }) => {
    asked.push(query);
    // a postcode the map does not have changes nothing for it
    return Promise.resolve(MAP[query] ?? MAP[query.replace(/ \d{5}(?=,)/, '')] ?? []);
  };
  const base = createTestDeps({ places });
  const deps = { ...base, geocoding: { ...base.geocoding, geocode } };
  const signal = new AbortController().signal;
  return { stay: await findStay(deps, stay, { destination, signal }), queries, asked, deps };
}

const AURORA = { name: 'Hotel Aurora', location: at(41.9052) };

describe('findStay', () => {
  it.each<[StayWords, number]>([
    [{ name: 'Sunny flat', address: 'Via Sistina 4', city: 'Rome' }, 41.905],
    [{ name: 'Sunny flat', address: 'Palazzo Rossi, Via Sistina 4, Interno 2, 00187 Roma' }, 41.905],
    // typed into one box, with or without the town
    [{ name: 'Hotel Aurora, Via Sistina 4' }, 41.905],
    [{ name: 'Hotel Aurora,Via Sistina 4,Roma' }, 41.905],
    [{ name: 'Via Sistina 4' }, 41.905],
    [{ name: 'Via Sistina 4, 00187 Roma' }, 41.905],
    // the map files a district under its city
    [{ name: 'Our place', address: 'Via Goffredo Mameli 9, Trastevere' }, 41.884],
    [{ name: 'Casa', address: 'Via Roma 12, 55100 Lucca' }, 43.843],
  ])('finds %o by its address when the map does not know the name', async (words, lat) => {
    expect((await find(words)).stay).toEqual({ location: expect.objectContaining({ lat }) as unknown });
  });

  it.each(['Calle Mayor, 5', 'Calle Mayor 5', 'Calle Mayor 5, Madrid'])('reads %s', async (address) => {
    const { stay } = await find({ address }, [], { destination: 'Madrid' });
    expect(stay?.location.lat).toBe(40.416);
  });

  it.each(['Calle Alta 5', 'Calle Madrid 5'])('does not take another street for %s', async (address) => {
    expect((await find({ address }, [], { destination: 'Madrid' })).stay).toBeUndefined();
  });

  it.each(['Via Sistina 9', 'Via Sistina 7', 'Rome'])(
    'does not take another door for %s',
    async (address) => {
      expect((await find({ name: 'Sunny flat', address })).stay).toBeUndefined();
    },
  );

  it('tells streets of one name apart by the postcode, and takes none of them without it', async () => {
    const inBerlin = async (address: string, found: Partial<PlaceSummary>[] = []) =>
      (await find({ name: 'Hotel Klee', address }, found, { destination: 'Berlin' })).stay?.location;
    expect(await inBerlin('Hauptstraße 5, 13158 Berlin')).toEqual(ROSENTHAL.location);
    expect(await inBerlin('Hauptstraße 5')).toBeUndefined();
    // the hotel itself is looked for around the right door only
    const hotel = { name: 'Hotel Klee', location: at(52.6001, 13.3801) };
    expect(await inBerlin('Hauptstraße 5, 13158 Berlin', [hotel])).toEqual(hotel.location);
    // on the map twice, as a shop and as the building
    expect(await inBerlin('Hauptstraße 7')).toEqual(at(52.489, 13.36));
    // the map has that street elsewhere in town only
    expect(await inBerlin('Hauptstraße 5, 10999 Berlin')).toBeUndefined();
  });

  it('knows an avenue by its number', async () => {
    const { stay } = await find({ address: '350 5th Ave, New York, NY 10118' }, [], {
      destination: 'New York',
    });
    expect(stay?.location.lat).toBe(40.748);
  });

  it('takes a street of a whole region only when a single town has it', async () => {
    const inTuscany = async (name: string) =>
      (await find({ name }, [], { destination: 'Tuscany' })).stay?.location;
    expect(await inTuscany('Casa Bella, Via Roma 5')).toBeUndefined();
    expect(await inTuscany('Casa Bella, Via del Pozzo 7')).toEqual(at(43.84, 10.5));
  });

  it('asks the map for the name and the town, which is all it understands', async () => {
    const { stay, queries } = await find({ name: 'Hotel Aurora', address: 'Via Sistina 4, 00187 Roma' }, [
      AURORA,
    ]);
    expect(queries).toEqual(['Hotel Aurora, Rome']);
    expect(stay).toMatchObject({ location: at(41.9052), place: { id: 'p0' } });
  });

  it('says that a bed is meant when the name does not', async () => {
    const types = ['hotel', 'tourism=hotel'];
    const { stay, queries } = await find({ name: 'The Hoxton' }, [
      { name: 'The Hoxton, Rome', location: at(41.917), types },
    ]);
    expect(queries).toEqual(['The Hoxton hotel, Rome']);
    expect(stay?.location).toEqual(at(41.917));

    const houses = ['ibis Roma Fiera', 'ibis Styles Roma Eur'].map((name, i) => ({
      name,
      location: at(41.82 + i / 20),
      types,
    }));
    expect((await find({ name: 'Ibis' }, houses)).stay).toBeUndefined();
    expect((await find({ name: 'Ibis Roma Fiera' }, houses)).stay?.location).toEqual(at(41.82));
  });

  it('looks in the trip when what follows the name is no town', async () => {
    const { stay, queries } = await find({ name: 'Hotel Aurora, near Termini station' }, [AURORA]);
    expect(queries).toEqual(['Hotel Aurora, Rome']);
    expect(stay?.location).toEqual(at(41.9052));
  });

  it('tells the houses of a chain apart by the address, and takes none without one', async () => {
    const houses = [{ ...AURORA, location: at(41.95) }, AURORA];
    expect((await find({ name: 'Hotel Aurora, Via Sistina 4' }, houses)).stay?.location).toEqual(at(41.9052));
    expect((await find({ name: 'Hotel Aurora' }, houses)).stay).toBeUndefined();
    // on the map twice, as a point and as a building
    const twice = [{ ...AURORA, location: at(41.9054) }, AURORA];
    expect((await find({ name: 'Hotel Aurora' }, twice)).stay?.location).toEqual(at(41.9054));
  });

  it.each(['Hotel', 'our apartment', 'Airbnb'])('does not look for a place called "%s"', async (name) => {
    const { stay, queries, asked } = await find({ name }, [{ name, location: at(41.95) }]);
    expect(stay).toBeUndefined();
    expect([...queries, ...asked]).toEqual([]);
  });

  it('is neither a church, a street nor another hotel, nor in another town', async () => {
    const name = 'Santa Maria';
    const wrong: Partial<PlaceSummary>[] = [
      { name, location: at(41.9), types: ['church', 'amenity=place_of_worship'] },
      { name, location: at(41.9), types: ['residential', 'highway=residential'] },
      { name: 'Hotel Zeus', location: at(41.9) },
      { name, location: at(45.4) },
      { name },
    ];
    for (const place of wrong) expect((await find({ name }, [place])).stay).toBeUndefined();
  });

  it('trusts a map that may not tell names with a hotel or an address only', async () => {
    const google = { id: 'google', content: 'reference' } as const;
    const lookUp = async (words: StayWords) =>
      (await find(words, [{ name: '', location: at(41.9052) }], google)).stay?.location;
    expect(await lookUp({ name: 'Hotel Aurora' })).toEqual(at(41.9052));
    expect(await lookUp({ name: 'The Hoxton, Via Sistina 4' })).toEqual(at(41.9052));
    expect(await lookUp({ name: "my sister's flat" })).toBeUndefined();
  });

  it('never throws: what fails is not found, and a town that may be meant is not replaced', async () => {
    const { deps } = await find({ name: 'Hotel Aurora' });
    const down = {
      ...deps,
      geocoding: { ...deps.geocoding, geocode: () => Promise.reject(new Error('down')) },
    };
    const signal = new AbortController().signal;
    await expect(findStay(down, AURORA, { destination: 'Rome', signal })).resolves.toBeUndefined();

    const geocode: GeocodingProvider['geocode'] = ({ query }) =>
      query === 'Lucca' ? Promise.reject(new Error('down')) : Promise.resolve(MAP[query] ?? []);
    const partly = { ...deps, geocoding: { ...deps.geocoding, geocode } };
    const inLucca = { address: 'Via Roma 12, 55100 Lucca' };
    await expect(findStay(partly, inLucca, { destination: 'Rome', signal })).resolves.toBeUndefined();
    await expect(
      findStay(deps, AURORA, { destination: 'Rome', signal: AbortSignal.abort() }),
    ).resolves.toBeUndefined();
  });

  it('keeps the address when the name cannot be looked up', async () => {
    const { deps } = await find({});
    const places = { ...deps.places, searchText: () => Promise.reject(new Error('down')) };
    const signal = new AbortController().signal;
    const words = { name: 'Hotel Aurora, Via Sistina 4' };
    await expect(findStay({ ...deps, places }, words, { destination: 'Rome', signal })).resolves.toEqual({
      location: at(41.905),
    });
  });
});
