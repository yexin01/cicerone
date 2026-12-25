import { isGoogleMode } from '../../env.ts';
import type { PlacesProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { createGooglePlaces } from './google.ts';
import { createMockPlaces } from './mock.ts';
import { createOsmPlaces } from './osm.ts';

/**
 * Google for search and details. OpenStreetMap answers for its own ids (an imported or older trip
 * may hold them), for suggestions when Google's may not be shown, and for suggestions whose name is
 * stored with the trip or the profile (destination, stay): Google's names may not be.
 */
function withOpenData(
  google: PlacesProvider,
  osm: PlacesProvider,
  googleAutocomplete: boolean,
): PlacesProvider {
  const suggestions = googleAutocomplete ? google : osm;
  return {
    id: google.id,
    content: google.content,
    autocompleteProviderId: suggestions.autocompleteProviderId ?? suggestions.id,
    searchText: (q) => google.searchText(q),
    getDetails: (placeId, opts) => (placeId.startsWith('osm:') ? osm : google).getDetails(placeId, opts),
    autocomplete: (q) => (q.kind === 'destination' || q.keepName ? osm : suggestions).autocomplete(q),
    resolvePhoto: (ref, maxWidthPx, signal) => google.resolvePhoto(ref, maxWidthPx, signal),
    attributions: () => google.attributions(),
  };
}

export function createPlacesProvider(ctx: ProviderContext): PlacesProvider {
  const { env } = ctx;
  if (env.mock) return createMockPlaces(ctx);
  if (!isGoogleMode(env)) return createOsmPlaces(ctx);

  // Google autocomplete results cannot be listed outside a Google map under EEA terms
  const autocomplete =
    env.googlePlacesAutocomplete === 'on' || (env.googlePlacesAutocomplete === 'auto' && !env.googleMapsEea);
  const google = createGooglePlaces(ctx, {
    content: env.googleMapsEea ? 'reference' : 'full',
    autocomplete,
  });
  return withOpenData(google, createOsmPlaces(ctx), autocomplete);
}
