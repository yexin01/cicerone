/**
 * Geocoding on open data: Open-Meteo (GeoNames) for well-known cities, Nominatim for every other
 * area, Photon and then Nominatim for sights and addresses. Time zones come from an offline table.
 */
import { haversineMeters } from '../../../shared/engine/geo.ts';
import type { LatLng } from '../../../shared/schemas.ts';
import { toAppError } from '../../lib/errors.ts';
import { clip } from '../../lib/prompt.ts';
import type { GeocodeResult, GeocodingProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { isAbortError, primaryLanguage } from '../places/common.ts';
import { normalizeName } from '../places/nameMatch.ts';
import { openData, type City, type OsmFeature } from '../places/openServices.ts';
import { countryName } from '../places/proximity.ts';
import { timeZoneAt } from '../places/timeZone.ts';

/** A query with one of these names a sight or an address, which the city table cannot answer. */
const NOT_A_CITY = new Set(
  'museum museo restaurant cafe bar hotel hostel station airport park garden church cathedral basilica tower gallery palace castle square piazza plaza market bridge temple shrine beach street road avenue via rue calle strasse lane'.split(
    ' ',
  ),
);
const PHOTON_LANGUAGES = new Set(['en', 'de', 'fr']);
const COUNTRY_ALIASES: Record<string, string> = {
  usa: 'US',
  'united states of america': 'US',
  uk: 'GB',
  'great britain': 'GB',
  england: 'GB',
  scotland: 'GB',
  wales: 'GB',
  uae: 'AE',
  holland: 'NL',
};
const NEARBY_METERS = 500_000;
/** Fewer people than this, and the name is likelier that of something else: "Bali" is an island. */
const LARGE_POPULATION = 500_000;
/** The same where the country is given, as in "Siena, Italy". */
const SUBSTANTIAL_POPULATION = 50_000;
/** A city this many times larger than its namesakes is the one that people mean. */
const FAR_LARGER = 5;
const SAME_SPOT_METERS = 100_000;
const AREA_KINDS = new Set(['city', 'region', 'country']);

const positionOf = (city: City): LatLng => ({ lat: city.latitude, lng: city.longitude });

/** The largest first, as the table has them, but those around `near` before all others. */
function townsCalled(wanted: string, found: City[], near: LatLng | undefined): City[] {
  // the table also completes names: "Bathinda" is no answer to "Bath", but it is better than nothing
  const called = found.filter((city) => {
    const name = normalizeName(city.name);
    return name === wanted || !name.startsWith(wanted);
  });
  const towns = called.length > 0 ? called : found;
  return nearFirst(
    towns.map((city) => ({ city, location: positionOf(city) })),
    near,
  ).map(({ city }) => city);
}

/**
 * Whether the first of `towns` is beyond doubt what `wanted` means. The table tells neither by which
 * of its names it found a city, nor that "Georgia, USA" is a state, nor whether "Valencia" is the one
 * in Spain or the larger one in Venezuela.
 */
function isCertain(towns: City[], wanted: string, inCountry: boolean, near: LatLng | undefined): boolean {
  const [best, ...others] = towns;
  if (!best || normalizeName(best.name) !== wanted) return false;
  const people = best.population ?? 0;
  const code = best.feature_code ?? 'PPL';
  const isNear = near !== undefined && haversineMeters(near, positionOf(best)) <= NEARBY_METERS;
  const enough = inCountry ? SUBSTANTIAL_POPULATION : LARGE_POPULATION;
  // islands and mountains are in the table too, but without their extent
  if (!code.startsWith('PPL') || !(people >= enough || code === 'PPLC' || isNear)) return false;
  return (
    isNear ||
    others.every(
      (other) =>
        people >= FAR_LARGER * (other.population ?? 0) ||
        haversineMeters(positionOf(best), positionOf(other)) <= SAME_SPOT_METERS,
    )
  );
}

/** Things that nobody means by the name of a destination, although they may carry it. */
const BY_THE_WAY = new Set(
  'shop office craft amenity highway building railway public_transport tourism=hotel tourism=hostel tourism=guest_house tourism=motel tourism=apartment tourism=chalet tourism=artwork tourism=information'.split(
    ' ',
  ),
);
const isDestination = ({ tagKey = '', tagValue = '' }: OsmFeature) =>
  !BY_THE_WAY.has(tagKey) && !BY_THE_WAY.has(`${tagKey}=${tagValue}`);

let countryNames: Set<string> | undefined;

function isCountry(name: string): boolean {
  if (!countryNames) {
    countryNames = new Set(Object.keys(COUNTRY_ALIASES));
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for (const a of letters) {
      for (const b of letters) {
        const found = countryName(a + b);
        if (found && found !== a + b) countryNames.add(normalizeName(found));
      }
    }
  }
  return countryNames.has(normalizeName(name));
}

function isCityLike(name: string, query: string): boolean {
  const words = normalizeName(name).split(' ');
  return !/\d/.test(query) && words.length <= 4 && !words.some((w) => NOT_A_CITY.has(w));
}

/** Every ", Region" or ", Country" after the name has to be one of the result's areas. */
function inContext(
  context: string[],
  countryCode: string | undefined,
  areas: readonly (string | undefined)[],
): boolean {
  const known = [...areas, countryCode, countryName(countryCode)].flatMap((a) =>
    a ? [normalizeName(a)] : [],
  );
  return context.every((part) => {
    const wanted = normalizeName(part);
    return (
      (countryCode !== undefined && COUNTRY_ALIASES[wanted] === countryCode.toUpperCase()) ||
      known.some((area) => area === wanted || ` ${area} `.includes(` ${wanted} `))
    );
  });
}

/** Keeps the provider's order, but lets results around `near` go first. */
function nearFirst<T extends { location: LatLng }>(results: T[], near: LatLng | undefined): T[] {
  if (!near) return results;
  const far = (r: T) => (haversineMeters(near, r.location) <= NEARBY_METERS ? 0 : 1);
  return [...results].sort((a, b) => far(a) - far(b));
}

function cityResult(city: City): GeocodeResult {
  const region = city.admin1 !== city.name ? city.admin1 : undefined;
  const country = city.country !== city.name ? city.country : undefined;
  const code = city.feature_code ?? '';
  return {
    name: city.name,
    displayName: [city.name, region, country].filter(Boolean).join(', '),
    location: { lat: city.latitude, lng: city.longitude },
    countryCode: city.country_code?.toUpperCase(),
    kind: code.startsWith('PCL') ? 'country' : /^(ADM|ISL)/.test(code) ? 'region' : 'city',
    placeRef: { provider: 'osm', id: `osm:geonames/${city.id}` },
  };
}

const SETTLEMENTS = new Set(
  'city town village hamlet municipality suburb borough city_district quarter neighbourhood'.split(' '),
);
const REGIONS = new Set(
  'continent state region province state_district county island archipelago'.split(' '),
);

function kindOf(f: OsmFeature): string {
  // Photon says what level a result is; Nominatim says so in `addresstype`
  const level = f.level ?? '';
  const value = f.tagKey === 'place' ? (f.tagValue ?? level) : level;
  if (value === 'country') return 'country';
  if (REGIONS.has(value)) return 'region';
  if (SETTLEMENTS.has(value)) return 'city';
  if (f.tagKey === 'highway') return 'street';
  if (level === 'house' && !f.name) return 'address';
  return 'poi';
}

function osmResult(f: OsmFeature): GeocodeResult[] {
  const { address } = f;
  const street = [address.street, address.housenumber].filter(Boolean).join(' ') || undefined;
  const name = f.name ?? street;
  if (!name) return [];
  const parts = [name, f.name ? street : undefined, address.city, address.state, address.country];
  return [
    {
      name,
      displayName: [...new Set(parts.filter(Boolean))].join(', '),
      location: f.location,
      countryCode: address.countryCode,
      postcode: address.postcode,
      kind: kindOf(f),
      placeRef: { provider: 'osm', id: `osm:${f.ref}` },
      boundingBox: f.boundingBox,
    },
  ];
}

export function createOpenGeocoding(ctx: ProviderContext): GeocodingProvider {
  const data = openData(ctx);

  async function geocode(q: Parameters<GeocodingProvider['geocode']>[0]): Promise<GeocodeResult[]> {
    const query = clip(q.query.trim(), 200);
    const [name = '', ...context] = query
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    if (!name) return [];
    const limit = Math.min(10, Math.max(1, Math.trunc(q.limit ?? 5)));
    const language = primaryLanguage(q.languageCode) ?? 'en';

    let answered = false;
    let failure: unknown;
    /** `undefined` when nobody answered, which is not the same as nothing found. */
    const attempt = async <T>(search: () => Promise<T[]>): Promise<T[] | undefined> => {
      try {
        const found = await search();
        answered = true;
        return found;
      } catch (err) {
        if (isAbortError(err) || q.signal?.aborted) throw err;
        failure = err;
        return undefined;
      }
    };

    const wanted = normalizeName(name);
    const isArea = isCityLike(name, query);
    // the city table would answer "Japan" with a village of that name
    const country = context.length === 0 && isCountry(name);
    let towns: City[] = [];
    if (isArea && !country) {
      const params = new URLSearchParams({ name, count: '20', language, format: 'json' });
      const found = (await attempt(() => data.cities(params, q.signal))) ?? [];
      const fitting = found.filter((city) =>
        inContext(context, city.country_code?.toUpperCase(), [city.country, city.admin1, city.admin2]),
      );
      towns = townsCalled(wanted, fitting, q.near);
    }

    /** The best `limit` of them, a country before a state of the same name when it could be one. */
    const answer = (results: GeocodeResult[]) => {
      const countries = country ? results.filter((r) => r.kind === 'country') : [];
      return nearFirst([...new Set([...countries, ...results])], q.near).slice(0, limit);
    };
    const matches = (f: OsmFeature) =>
      inContext(context, f.address.countryCode, [
        f.address.district,
        f.address.city,
        f.address.county,
        f.address.state,
        f.address.country,
      ]);
    // Nominatim reads the ", Region" part as a constraint, whatever language it is written in
    const nominatim = async () => {
      const params = { q: query, limit: String(Math.max(limit, 5)) };
      const found = await attempt(() => data.nominatimSearch(params, language, q.signal));
      return found && [...found.filter(matches), ...found.filter((f) => !matches(f))];
    };

    if (isCertain(towns, wanted, context.length > 0, q.near)) return answer(towns.map(cityResult));

    let onMap: OsmFeature[] | undefined;
    if (isArea) {
      // it knows every name of a place, and puts what is best known first: for "Lake Como" the lake,
      // not the town in New Jersey
      onMap = await nominatim();
      const [town] = towns;
      const bearsIt = (f: OsmFeature) => f.names.some((n) => ` ${normalizeName(n)} `.includes(` ${wanted} `));
      // "Saigon" is no name on the map, but it leads both of them to the same city
      const agree = (f: OsmFeature | undefined) =>
        f && town && haversineMeters(f.location, positionOf(town)) <= SAME_SPOT_METERS;
      const results = (onMap ?? [])
        .filter((f, i) => isDestination(f) && (bearsIt(f) || (i === 0 && agree(f))))
        .flatMap(osmResult);
      if (results.length > 0) return answer(results);
      if (onMap && towns.length > 0) return answer(towns.map(cityResult));
    }

    const photonParams = new URLSearchParams({ q: query, limit: String(limit + 3) });
    if (PHOTON_LANGUAGES.has(language)) photonParams.set('lang', language);
    if (q.near) {
      photonParams.set('lat', String(q.near.lat));
      photonParams.set('lon', String(q.near.lng));
    }
    const photon = (await attempt(() => data.photonSearch(photonParams, q.signal))) ?? [];
    let results = photon.filter(matches).flatMap(osmResult);
    if (towns.length > 0) {
      // an island or region of that name beats a village; a shop of that name does not
      const areas = results.filter((r) => AREA_KINDS.has(r.kind ?? '') && normalizeName(r.name) === wanted);
      results = areas.length > 0 ? areas : towns.map(cityResult);
    } else if (results.length === 0) {
      results = ((isArea ? onMap : await nominatim()) ?? []).flatMap(osmResult);
    }
    if (!answered && failure) throw toAppError(failure);
    return answer(results);
  }

  return {
    id: 'open',
    geocode,
    async reverse({ location, languageCode, signal }) {
      const params = new URLSearchParams({ lat: String(location.lat), lon: String(location.lng) });
      const language = primaryLanguage(languageCode) ?? 'en';
      if (PHOTON_LANGUAGES.has(language)) params.set('lang', language);
      const [found] = (await data.photonReverse(params, signal)).flatMap(osmResult);
      return found ?? null;
    },
    timeZone: (location) => Promise.resolve(timeZoneAt(location)),
  };
}
