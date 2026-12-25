/** Google Places API (New). Not implemented yet. */
import type { PlacesProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { unavailable } from '../unavailable.ts';

export interface GooglePlacesOptions {
  /** `reference` under EEA terms: only ids and coordinates come from Google. */
  content: 'full' | 'reference';
  /** False when autocomplete is served by open data; `places/index.ts` does that routing. */
  autocomplete: boolean;
}

export function createGooglePlaces(_ctx: ProviderContext, opts: GooglePlacesOptions): PlacesProvider {
  return {
    id: 'google',
    content: opts.content,
    autocompleteProviderId: 'google',
    searchText: () => unavailable('places'),
    getDetails: () => unavailable('places'),
    autocomplete: () => unavailable('places'),
    resolvePhoto: () => unavailable('places'),
    attributions: () => ['Google Maps'],
  };
}
