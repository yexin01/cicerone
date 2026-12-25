/** OpenStreetMap places (Photon, Nominatim, Overpass, Wikipedia). Not implemented yet. */
import type { PlacesProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { unavailable } from '../unavailable.ts';

export function createOsmPlaces(_ctx: ProviderContext): PlacesProvider {
  return {
    id: 'osm',
    content: 'full',
    searchText: () => unavailable('places'),
    getDetails: () => unavailable('places'),
    autocomplete: () => unavailable('places'),
    resolvePhoto: () => unavailable('places'),
    attributions: () => ['© OpenStreetMap contributors'],
  };
}
