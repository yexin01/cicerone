/** Where short share links come from, when the deployment has accounts. Without one, links carry the trip. */

import { useSyncExternalStore } from 'react';
import type { Itinerary } from '../../../shared/schemas.ts';

export interface ShareBackend {
  create(tripId: string, shareable: Itinerary): Promise<{ token: string; url: string }>;
  revoke(tripId: string): Promise<void>;
  get(token: string): Promise<Itinerary | null>;
}

let backend: ShareBackend | null = null;
const listeners = new Set<() => void>();

/** Called by the accounts feature; returns the matching "unregister". */
export function registerShareBackend(next: ShareBackend): () => void {
  backend = next;
  for (const listener of listeners) listener();
  return () => {
    if (backend !== next) return;
    backend = null;
    for (const listener of listeners) listener();
  };
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useShareBackend(): ShareBackend | null {
  return useSyncExternalStore(subscribe, () => backend);
}
