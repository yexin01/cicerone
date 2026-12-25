/**
 * Short ids for the places a lookup returned. The model names a place only by handle, so it cannot
 * supply a place id or coordinates of its own.
 */
import type { LatLng, PlaceProviderId } from '../../../../shared/schemas.ts';

export interface KnownPlace {
  handle: string;
  provider: PlaceProviderId;
  id: string;
  /** What we call it: the provider's name in `full` mode, our own query in `reference` mode. */
  label: string;
  location?: LatLng;
  address?: string;
  /** Every query of ours that returned it, the first one first. */
  queries: string[];
}

export class HandleRegistry {
  #byKey = new Map<string, KnownPlace>();
  #byHandle = new Map<string, KnownPlace>();

  add(place: Omit<KnownPlace, 'handle' | 'queries'>, query: string): KnownPlace {
    const key = `${place.provider}:${place.id}`;
    const known = this.#byKey.get(key);
    if (known) {
      known.queries.push(query);
      return known;
    }
    const entry = { ...place, handle: `pl${this.#byKey.size + 1}`, queries: [query] };
    this.#byKey.set(key, entry);
    this.#byHandle.set(entry.handle, entry);
    return entry;
  }

  get(handle: string): KnownPlace | undefined {
    return this.#byHandle.get(handle);
  }

  all(): KnownPlace[] {
    return [...this.#byKey.values()];
  }
}
