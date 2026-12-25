/** Open-data geocoding (Open-Meteo for cities, Photon, Nominatim). Not implemented yet. */
import type { GeocodingProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { unavailable } from '../unavailable.ts';

export function createOpenGeocoding(_ctx: ProviderContext): GeocodingProvider {
  return {
    id: 'open',
    geocode: () => unavailable('geocoding'),
    reverse: () => unavailable('geocoding'),
    timeZone: () => unavailable('geocoding'),
  };
}
