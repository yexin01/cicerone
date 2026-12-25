/** Cities known to demo mode. The first three also have a place gazetteer. */
import type { LatLng } from '../../../shared/schemas.ts';
import { haversineMeters } from '../routing/estimate.ts';

export interface DemoCity {
  key: string;
  name: string;
  aliases?: string[];
  country: string;
  countryCode: string;
  timeZone: string;
  location: LatLng;
}

const city = (
  key: string,
  name: string,
  country: string,
  countryCode: string,
  timeZone: string,
  lat: number,
  lng: number,
  aliases?: string[],
): DemoCity => ({ key, name, aliases, country, countryCode, timeZone, location: { lat, lng } });

export const CITIES: readonly DemoCity[] = [
  city('rome', 'Rome', 'Italy', 'IT', 'Europe/Rome', 41.9028, 12.4964, ['Roma']),
  city('lisbon', 'Lisbon', 'Portugal', 'PT', 'Europe/Lisbon', 38.7223, -9.1393, ['Lisboa']),
  city('tokyo', 'Tokyo', 'Japan', 'JP', 'Asia/Tokyo', 35.6762, 139.6503),
  city('paris', 'Paris', 'France', 'FR', 'Europe/Paris', 48.8566, 2.3522),
  city('barcelona', 'Barcelona', 'Spain', 'ES', 'Europe/Madrid', 41.3874, 2.1686),
  city('london', 'London', 'United Kingdom', 'GB', 'Europe/London', 51.5074, -0.1278),
  city('new-york', 'New York', 'United States', 'US', 'America/New_York', 40.7128, -74.006, ['NYC']),
  city('kyoto', 'Kyoto', 'Japan', 'JP', 'Asia/Tokyo', 35.0116, 135.7681),
  city('florence', 'Florence', 'Italy', 'IT', 'Europe/Rome', 43.7696, 11.2558, ['Firenze']),
  city('venice', 'Venice', 'Italy', 'IT', 'Europe/Rome', 45.4408, 12.3155, ['Venezia']),
  city('berlin', 'Berlin', 'Germany', 'DE', 'Europe/Berlin', 52.52, 13.405),
  city('porto', 'Porto', 'Portugal', 'PT', 'Europe/Lisbon', 41.1579, -8.6291),
  city('amsterdam', 'Amsterdam', 'Netherlands', 'NL', 'Europe/Amsterdam', 52.3676, 4.9041),
  city('prague', 'Prague', 'Czechia', 'CZ', 'Europe/Prague', 50.0755, 14.4378, ['Praha']),
  city('istanbul', 'Istanbul', 'Turkey', 'TR', 'Europe/Istanbul', 41.0082, 28.9784),
  city('marrakech', 'Marrakech', 'Morocco', 'MA', 'Africa/Casablanca', 31.6295, -7.9811),
  city('bangkok', 'Bangkok', 'Thailand', 'TH', 'Asia/Bangkok', 13.7563, 100.5018),
  city('sydney', 'Sydney', 'Australia', 'AU', 'Australia/Sydney', -33.8688, 151.2093),
];

/** Lower case without diacritics, for matching. */
export function normalizeText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function cityNames(c: DemoCity): string[] {
  return [c.name, ...(c.aliases ?? [])].map(normalizeText);
}

export function findCityInText(text: string): DemoCity | undefined {
  const padded = ` ${normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  return CITIES.find((c) => cityNames(c).some((name) => padded.includes(` ${name} `)));
}

export function nearestCity(location: LatLng, maxKm = 60): DemoCity | undefined {
  let best: DemoCity | undefined;
  let bestMeters = maxKm * 1000;
  for (const c of CITIES) {
    const meters = haversineMeters(location, c.location);
    if (meters <= bestMeters) {
      best = c;
      bestMeters = meters;
    }
  }
  return best;
}
