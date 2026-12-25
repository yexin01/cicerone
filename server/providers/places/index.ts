import { isGoogleMode } from '../../env.ts';
import type { PlacesProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { createGooglePlaces } from './google.ts';
import { createMockPlaces } from './mock.ts';
import { createOsmPlaces } from './osm.ts';

/** Search and details from one provider, keystroke suggestions from another. */
function withAutocomplete(base: PlacesProvider, suggestions: PlacesProvider): PlacesProvider {
  return {
    id: base.id,
    content: base.content,
    autocompleteProviderId: suggestions.autocompleteProviderId ?? suggestions.id,
    searchText: (q) => base.searchText(q),
    getDetails: (placeId, opts) => base.getDetails(placeId, opts),
    autocomplete: (q) => suggestions.autocomplete(q),
    resolvePhoto: (ref, maxWidthPx, signal) => base.resolvePhoto(ref, maxWidthPx, signal),
    attributions: () => base.attributions(),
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
  return autocomplete ? google : withAutocomplete(google, createOsmPlaces(ctx));
}
