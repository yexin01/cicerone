/**
 * "Saved for later": what was imported before there is a trip to put it in. Kept on this device
 * only, under the same storage rules as trips: nothing from Google Maps beyond ids (and, briefly,
 * coordinates). Every change re-reads storage first, so several tabs do not overwrite each other.
 */

import { create } from 'zustand';
import { isSafeHttpUrl } from '../../../shared/links.ts';
import { ItinerarySchema, WishlistItemSchema } from '../../../shared/schemas.ts';
import type { ExtractedPlace, PlaceSummary, WishlistItem } from '../../../shared/schemas.ts';
import { sanitizeForStorage } from '../../../shared/storage.ts';
import {
  browserStorage,
  isRecord,
  parseJson,
  persistError,
  readItem,
  watchStorage,
  writeItem,
} from '../../lib/stores/persistence.ts';
import type { PersistError, StorageLike } from '../../lib/stores/persistence.ts';

export const INBOX_STORAGE_KEY = 'cicerone.import.v1';
/** Enough for any trip being dreamed up, small enough to leave room for the trips themselves. */
export const MAX_KEPT = 200;
const MAX_CONTENT = 2000;

/** Only what is shown later, and nothing a provider forbids keeping. */
function slimPlace(place: PlaceSummary): PlaceSummary {
  const open = place.provider !== 'google';
  return {
    provider: place.provider,
    id: place.id,
    name: place.name,
    ...(place.location ? { location: place.location } : {}),
    ...(open && place.address ? { address: place.address } : {}),
    ...(open && place.primaryTypeLabel ? { primaryTypeLabel: place.primaryTypeLabel } : {}),
  };
}

function slimSource(source: WishlistItem['source']): WishlistItem['source'] {
  if (!source) return undefined;
  const { url, thumbnailUrl, ...rest } = source;
  return {
    ...rest,
    ...(url && isSafeHttpUrl(url) ? { url } : {}),
    ...(thumbnailUrl && isSafeHttpUrl(thumbnailUrl) ? { thumbnailUrl } : {}),
  };
}

/** The copy of an item that may be written to storage. */
export function itemForStorage(item: WishlistItem, now: string = new Date().toISOString()): WishlistItem {
  // the rules for trips are the rules here too: apply them to a trip holding only this item
  const shell = ItinerarySchema.parse({
    id: 'inbox',
    destination: '',
    days: [],
    logistics: { arrival: { type: 'flight' }, departure: { type: 'flight' }, accommodation: {} },
    wishlist: [item],
  });
  const safe = sanitizeForStorage(shell, { now }).wishlist[0] ?? item;
  const places = safe.places?.map((place): ExtractedPlace =>
    place.place ? { ...place, place: slimPlace(place.place) } : place,
  );
  return {
    ...safe,
    content: safe.content.slice(0, MAX_CONTENT),
    ...(places ? { places } : {}),
    ...(safe.source ? { source: slimSource(safe.source) } : {}),
  };
}

interface Stored {
  items: WishlistItem[];
  /** Entries this version cannot read. Written back untouched. */
  unreadable: unknown[];
}

const EMPTY: Stored = { items: [], unreadable: [] };

function parseStored(raw: string): Stored | null {
  const json = parseJson(raw);
  if (!isRecord(json) || !Array.isArray(json.items)) return null;
  const now = new Date().toISOString();
  const items: WishlistItem[] = [];
  const unreadable: unknown[] = [];
  for (const entry of json.items as unknown[]) {
    const parsed = WishlistItemSchema.safeParse(entry);
    // sanitised on the way in as well: kept coordinates expire
    if (parsed.success) items.push(itemForStorage(parsed.data, now));
    else unreadable.push(entry);
  }
  return { items, unreadable };
}

export type KeepOutcome = 'kept' | 'session_only' | 'full' | 'not_saved';

interface InboxState {
  /** Newest first. */
  items: WishlistItem[];
  error: PersistError | null;
  keep: (item: WishlistItem) => KeepOutcome;
  remove: (id: string) => { item: WishlistItem; restore: () => void } | null;
  /** Forgets every kept item, and what was set aside as unreadable. Returns the way back. */
  clear: () => () => void;
  /** Reads storage again. */
  reload: () => void;
}

export function createInboxStore(storage: StorageLike | null = browserStorage()) {
  let stored: Stored = EMPTY;
  let lastRaw: string | null | undefined;

  /** The latest stored state, or what is in memory when storage cannot be read. */
  const read = (): Stored => {
    if (!storage) return stored;
    const raw = readItem(storage, INBOX_STORAGE_KEY);
    if (raw === undefined || raw === lastRaw) return stored;
    lastRaw = raw;
    if (raw === null) stored = EMPTY;
    else {
      const parsed = parseStored(raw);
      // damaged: set it aside rather than overwrite it with the next change
      if (!parsed) writeItem(storage, `${INBOX_STORAGE_KEY}.corrupt`, raw);
      stored = parsed ?? EMPTY;
    }
    return stored;
  };

  const write = (next: Stored): PersistError | null => {
    if (!storage) return persistError('unavailable');
    const raw = JSON.stringify({ version: 1, items: [...next.items, ...next.unreadable] });
    const error = writeItem(storage, INBOX_STORAGE_KEY, raw);
    if (!error) lastRaw = raw;
    return error;
  };

  const store = create<InboxState>()((set) => {
    const commit = (next: Stored): PersistError | null => {
      const error = write(next);
      // a full device keeps the old list, so that nothing claims to be saved which is not
      if (error?.kind !== 'quota') {
        stored = next;
        set({ items: next.items });
      }
      set({ error });
      return error;
    };

    return {
      items: read().items,
      error: null,

      keep(item) {
        const current = read();
        const others = current.items.filter((other) => other.id !== item.id);
        if (others.length >= MAX_KEPT) return 'full';
        const next = { ...current, items: [itemForStorage(item), ...others] };
        const error = commit(next);
        if (!error) return 'kept';
        return error.kind === 'quota' ? 'not_saved' : 'session_only';
      },

      remove(id) {
        const current = read();
        const at = current.items.findIndex((item) => item.id === id);
        const item = current.items[at];
        if (!item) return null;
        commit({ ...current, items: current.items.filter((other) => other.id !== id) });
        return {
          item,
          restore() {
            const latest = read();
            if (latest.items.some((other) => other.id === id)) return;
            const items = [...latest.items];
            items.splice(Math.min(at, items.length), 0, item);
            commit({ ...latest, items });
          },
        };
      },

      clear() {
        const keys = [INBOX_STORAGE_KEY, `${INBOX_STORAGE_KEY}.corrupt`];
        const removed = read();
        const corrupt = storage ? readItem(storage, keys[1]!) : null;
        for (const key of keys) {
          try {
            storage?.removeItem(key);
          } catch {
            // nothing can be stored here, so nothing is left behind
          }
        }
        lastRaw = null;
        stored = EMPTY;
        set({ items: [], error: null });
        return () => {
          const latest = read();
          const kept = new Set(latest.items.map((item) => item.id));
          commit({
            items: [...latest.items, ...removed.items.filter((item) => !kept.has(item.id))],
            unreadable: [...latest.unreadable, ...removed.unreadable],
          });
          if (storage && corrupt) writeItem(storage, keys[1]!, corrupt);
        };
      },

      reload() {
        lastRaw = undefined;
        stored = EMPTY;
        set({ items: read().items, error: null });
      },
    };
  });

  watchStorage([INBOX_STORAGE_KEY], () => store.setState({ items: read().items }));
  return store;
}

export const useInboxStore = createInboxStore();

/** Places imports kept on this device for a trip that does not exist yet. */
export const useSavedForLater = (): WishlistItem[] => useInboxStore((state) => state.items);
