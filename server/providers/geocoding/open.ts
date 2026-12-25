/**
 * Geocoding on open data: Open-Meteo (GeoNames) for cities, Photon and then Nominatim for
 * everything else. Time zones come from an offline table.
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
/** Below this a namesake village is likelier than the place meant. */
const SUBSTANTIAL_POPULATION = 50_000;
const AREA_KINDS = new Set(['city', 'region', 'country']);

function isProminent(city: City, near: LatLng | undefined): boolean {
  const location = { lat: city.latitude, lng: city.longitude };
  return (
    (city.population ?? 0) >= SUBSTANTIAL_POPULATION ||
    /^PPL[AC]$/.test(city.feature_code ?? '') ||
    (near !== undefined && haversineMeters(near, location) <= NEARBY_METERS)
  );
}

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
    kind: code.startsWith('PCL') ? 'country' : code.startsWith('ADM') ? 'region' : 'city',
    placeRef: { provider: 'osm', id: `osm:geonames/${city.id}` },
  };
}

const SETTLEMENTS = new Set(['city', 'town', 'village', 'hamlet', 'municipality', 'suburb', 'borough']);
const REGIONS = new Set(['state', 'region', 'province', 'county', 'island', 'archipelago']);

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
    const attempt = async <T>(search: () => Promise<T[]>): Promise<T[]> => {
      try {
        const found = await search();
        answered = true;
        return found;
      } catch (err) {
        if (isAbortError(err) || q.signal?.aborted) throw err;
        failure = err;
        return [];
      }
    };

    // a village from the city table, kept in case the map knows nothing bigger of that name
    let minor: GeocodeResult[] = [];
    // the city table would answer "Japan" with a village of that name
    if (isCityLike(name, query) && !(context.length === 0 && isCountry(name))) {
      const params = new URLSearchParams({
        name,
        count: String(context.length > 0 ? 20 : Math.max(limit, 5)),
        language,
        format: 'json',
      });
      const cities = (await attempt(() => data.cities(params, q.signal))).filter((city) =>
        inContext(context, city.country_code?.toUpperCase(), [city.country, city.admin1, city.admin2]),
      );
      const exact = cities.filter((city) => normalizeName(city.name) === normalizeName(name));
      const [best] = nearFirst(
        (exact.length > 0 ? exact : cities).map((city) => ({
          city,
          location: { lat: city.latitude, lng: city.longitude },
        })),
        q.near,
      );
      if (best) {
        const pool = exact.length > 0 ? exact : cities;
        const found = nearFirst(pool.map(cityResult), q.near).slice(0, limit);
        if (context.length > 0 || isProminent(best.city, q.near)) return found;
        minor = found;
      }
    }

    const matches = (f: OsmFeature) =>
      inContext(context, f.address.countryCode, [
        f.address.district,
        f.address.city,
        f.address.county,
        f.address.state,
        f.address.country,
      ]);

    const photonParams = new URLSearchParams({ q: query, limit: String(limit + 3) });
    if (PHOTON_LANGUAGES.has(language)) photonParams.set('lang', language);
    if (q.near) {
      photonParams.set('lat', String(q.near.lat));
      photonParams.set('lon', String(q.near.lng));
    }
    const photon = (await attempt(() => data.photonSearch(photonParams, q.signal))).filter(matches);
    let results = photon.flatMap(osmResult);

    if (results.length === 0 && (minor.length === 0 || context.length > 0)) {
      // Nominatim reads the ", Region" part as a constraint, whatever language it is written in
      const params = new URLSearchParams({
        q: query,
        format: 'jsonv2',
        limit: String(limit),
        addressdetails: '1',
        namedetails: '1',
        'accept-language': language,
      });
      const found = await attempt(() => data.nominatimSearch(params, language, q.signal));
      results = [...found.filter(matches), ...found.filter((f) => !matches(f))].flatMap(osmResult);
    }

    if (minor.length > 0) {
      // an island or region of that name ("Bali") beats a village; a shop of that name does not
      const areas = results.filter(
        (r) => AREA_KINDS.has(r.kind ?? '') && normalizeName(r.name) === normalizeName(name),
      );
      results = areas.length > 0 ? areas : minor;
    }
    if (!answered && failure) throw toAppError(failure);
    return nearFirst(results, q.near).slice(0, limit);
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
