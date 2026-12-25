/** Small facts about a place, worded the same way on cards and in the details panel. */

import type { PlaceSummary } from '../../../shared/schemas.ts';

const PRICE_LEVELS = ['Free', 'Inexpensive', 'Moderate', 'Expensive', 'Very expensive'];

export const priceLevelLabel = (level: number | undefined): string | undefined =>
  level === undefined ? undefined : PRICE_LEVELS[level];

/** Credits the provider requires beside its content, each once. */
export function sourcesOf(place: Pick<PlaceSummary, 'provider' | 'attributions'>): string[] {
  const own = place.provider === 'google' ? ['Google Maps'] : [];
  return [...new Set([...(place.attributions ?? []), ...own])];
}
