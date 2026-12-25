/** Demo geocoding from the city table and the gazetteer; anything else gets a stable made-up point. */
import { hashString } from '../../lib/hash.ts';
import type { GeocodeResult, GeocodingProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { DEMO_PLACES } from '../places/gazetteer.ts';
import { CITIES, findCityInText, nearestCity, normalizeText, type DemoCity } from './cities.ts';

const cityResult = (city: DemoCity): GeocodeResult => ({
  name: city.name,
  displayName: `${city.name}, ${city.country}`,
  location: city.location,
  countryCode: city.countryCode,
  kind: 'city',
  placeRef: { provider: 'mock', id: `mock-city-${city.key}` },
});

function lookup(query: string): GeocodeResult[] {
  const text = normalizeText(query.trim());
  if (!text) return [];
  const places = DEMO_PLACES.filter((p) => text.includes(normalizeText(p.name))).map((p) => ({
    name: p.name,
    displayName: p.name,
    location: p.location,
    countryCode: CITIES.find((c) => c.key === p.city)?.countryCode,
    kind: 'poi',
    placeRef: { provider: 'mock' as const, id: p.id },
  }));
  const city = findCityInText(query);
  if (places.length > 0) return places;
  if (city) return [cityResult(city)];
  const partial = CITIES.filter((c) => normalizeText(c.name).startsWith(text));
  if (partial.length > 0) return partial.map(cityResult);

  const hash = hashString(text);
  const name = query.split(',')[0]?.trim() || query.trim();
  return [
    {
      name,
      displayName: query.trim(),
      location: { lat: ((hash % 1050) - 450) / 10, lng: (((hash >>> 11) % 3600) - 1800) / 10 },
      kind: 'city',
    },
  ];
}

export function createMockGeocoding(_ctx?: ProviderContext): GeocodingProvider {
  return {
    id: 'mock',
    geocode: ({ query, limit = 5 }) => Promise.resolve(lookup(query).slice(0, limit)),
    reverse({ location }) {
      const city = nearestCity(location, 100);
      return Promise.resolve(
        city
          ? cityResult(city)
          : { name: 'Demo location', displayName: 'Demo location', location, kind: 'poi' },
      );
    },
    timeZone(location) {
      const city = nearestCity(location, 300);
      if (city) return Promise.resolve(city.timeZone);
      const offset = Math.round(location.lng / 15);
      // the sign of Etc/GMT zones is inverted: Etc/GMT-9 is nine hours ahead of UTC
      return Promise.resolve(
        offset === 0 ? 'Etc/UTC' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`,
      );
    },
  };
}
