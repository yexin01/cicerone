/**
 * What the briefing keeps on the device: the storable part of each trip's brief, so it can be read
 * without a connection, and the traveler's packing list. The live updates are never passed in here:
 * they are shown when they arrive and not kept.
 */

import { useMemo } from 'react';
import { create } from 'zustand';
import { z } from 'zod';
import {
  browserStorage,
  parseJson,
  readItem,
  watchStorage,
  writeItem,
} from '../../lib/stores/persistence.ts';
import type { BriefResponse } from '../../../shared/api.ts';
import { DestinationBriefSchema } from '../../../shared/schemas.ts';

export const BRIEF_STORAGE_KEY = 'cicerone.brief.v1';
/** A brief is a few kilobytes; only the most recently opened trips are kept. */
const MAX_TRIPS = 12;
export const MAX_ITEM_LENGTH = 120;
const MAX_ITEMS = 200;

const PackingItemSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1).max(MAX_ITEM_LENGTH),
  packed: z.boolean(),
});
export type PackingItem = z.infer<typeof PackingItemSchema>;

const SavedBriefSchema = z.object({
  savedAt: z.string(),
  /** What was asked for; a saved copy of another destination or other dates is not shown. */
  signature: z.string(),
  advice: z.enum(['written', 'unavailable']).optional(),
  brief: DestinationBriefSchema,
});
export type SavedBrief = z.infer<typeof SavedBriefSchema>;

const EntrySchema = z.object({
  saved: SavedBriefSchema.optional().catch(undefined),
  items: z.array(PackingItemSchema).catch([]),
  /** Suggestions already put on the list once, so that a removed one does not come back. */
  offered: z.array(z.string()).catch([]),
  updatedAt: z.number().catch(0),
});
export type BriefEntry = z.infer<typeof EntrySchema>;

const StoredSchema = z.object({ trips: z.record(z.string(), z.unknown()).catch({}) });

function read(): Record<string, BriefEntry> {
  const storage = browserStorage();
  const raw = storage ? readItem(storage, BRIEF_STORAGE_KEY) : null;
  const stored = StoredSchema.safeParse(raw ? parseJson(raw) : {});
  if (!stored.success) return {};
  return Object.fromEntries(
    Object.entries(stored.data.trips).flatMap(([id, value]) => {
      const entry = EntrySchema.safeParse(value);
      return entry.success ? [[id, entry.data] as const] : [];
    }),
  );
}

const EMPTY: BriefEntry = { saved: undefined, items: [], offered: [], updatedAt: 0 };

interface BriefState {
  trips: Record<string, BriefEntry>;
  /** The last change could not be written to the device. */
  unsaved: boolean;
  keep: (tripId: string, signature: string, response: BriefResponse, at: string) => void;
  offer: (tripId: string, suggestions: readonly string[]) => void;
  addItem: (tripId: string, text: string) => void;
  setPacked: (tripId: string, id: string, packed: boolean) => void;
  renameItem: (tripId: string, id: string, text: string) => void;
  removeItem: (tripId: string, id: string) => void;
  restoreItem: (tripId: string, item: PackingItem, index: number) => void;
  unpackAll: (tripId: string) => void;
  /** Drops what is kept for trips that no longer exist. */
  forget: (tripIds: readonly string[]) => void;
}

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const clean = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, MAX_ITEM_LENGTH);
const same = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

export const useBriefStore = create<BriefState>()((set, get) => {
  const change = (tripId: string, edit: (entry: BriefEntry) => BriefEntry) => {
    // Another tab may have written since; after a failed write, memory is the newer copy.
    const trips = get().unsaved ? { ...get().trips } : { ...get().trips, ...read() };
    const current = Object.hasOwn(trips, tripId) ? trips[tripId]! : EMPTY;
    const next = edit(current);
    if (next === current) return;
    trips[tripId] = { ...next, updatedAt: Date.now() };
    const kept = Object.fromEntries(
      Object.entries(trips)
        .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_TRIPS),
    );
    const storage = browserStorage();
    const error = storage
      ? writeItem(storage, BRIEF_STORAGE_KEY, JSON.stringify({ trips: kept }))
      : 'unavailable';
    set({ trips: kept, unsaved: error !== null });
  };
  const items = (tripId: string, edit: (list: PackingItem[]) => PackingItem[]) =>
    change(tripId, (entry) => ({ ...entry, items: edit(entry.items) }));

  return {
    trips: read(),
    unsaved: false,

    keep: (tripId, signature, response, at) => {
      // An answer written from web search results may only be shown, not kept.
      if (response.grounding) return;
      const saved: SavedBrief = {
        savedAt: at,
        signature,
        ...(response.advice ? { advice: response.advice } : {}),
        brief: response.brief,
      };
      change(tripId, (entry) => {
        const before = entry.saved;
        if (before?.signature === signature) {
          if (before.savedAt === at) return entry;
          // A copy with the written advice is worth more offline than a newer one without it.
          if (saved.advice === 'unavailable' && before.advice !== 'unavailable') return entry;
        }
        return { ...entry, saved };
      });
    },

    offer: (tripId, suggestions) =>
      change(tripId, (entry) => {
        const fresh = [...new Set(suggestions.map(clean))].filter(
          (text) => text !== '' && !entry.offered.some((o) => same(o, text)),
        );
        if (fresh.length === 0) return entry;
        const added = fresh
          .filter((text) => !entry.items.some((item) => same(item.text, text)))
          .map((text) => ({ id: newId(), text, packed: false }));
        return {
          ...entry,
          items: [...entry.items, ...added].slice(0, MAX_ITEMS),
          offered: [...entry.offered, ...fresh],
        };
      }),

    addItem: (tripId, text) => {
      const value = clean(text);
      if (value === '') return;
      items(tripId, (list) =>
        list.some((item) => same(item.text, value))
          ? list
          : [...list, { id: newId(), text: value, packed: false }].slice(0, MAX_ITEMS),
      );
    },
    setPacked: (tripId, id, packed) =>
      items(tripId, (list) => list.map((i) => (i.id === id ? { ...i, packed } : i))),
    renameItem: (tripId, id, text) => {
      const value = clean(text);
      if (value !== '') items(tripId, (list) => list.map((i) => (i.id === id ? { ...i, text: value } : i)));
    },
    removeItem: (tripId, id) => items(tripId, (list) => list.filter((i) => i.id !== id)),
    restoreItem: (tripId, item, index) =>
      items(tripId, (list) =>
        list.some((i) => i.id === item.id) ? list : [...list.slice(0, index), item, ...list.slice(index)],
      ),
    unpackAll: (tripId) => items(tripId, (list) => list.map((i) => ({ ...i, packed: false }))),

    forget: (tripIds) => {
      const trips = get().unsaved ? { ...get().trips } : { ...get().trips, ...read() };
      const found = tripIds.filter((id) => Object.hasOwn(trips, id));
      if (found.length === 0) return;
      for (const id of found) delete trips[id];
      const storage = browserStorage();
      const error = storage
        ? writeItem(storage, BRIEF_STORAGE_KEY, JSON.stringify({ trips }))
        : 'unavailable';
      set({ trips, unsaved: error !== null });
    },
  };
});

watchStorage([BRIEF_STORAGE_KEY], () => useBriefStore.setState({ trips: read() }));

/** Everything the two hold of one trip: nothing added since is lost by bringing the old back. */
function joined(before: BriefEntry, since: BriefEntry): BriefEntry {
  const added = since.items.filter(
    (item) => !before.items.some((other) => other.id === item.id || same(other.text, item.text)),
  );
  return {
    saved: since.saved ?? before.saved,
    items: [...before.items, ...added].slice(0, MAX_ITEMS),
    offered: [...new Set([...before.offered, ...since.offered])],
    updatedAt: Math.max(before.updatedAt, since.updatedAt),
  };
}

/** For "delete everything": forgets every saved briefing and packing list. Returns the way back. */
export function clearBriefData(): () => void {
  const removed = { ...useBriefStore.getState().trips, ...read() };
  try {
    browserStorage()?.removeItem(BRIEF_STORAGE_KEY);
  } catch {
    // nothing can be stored here, so nothing is left behind
  }
  useBriefStore.setState({ trips: {}, unsaved: false });
  return () => {
    const trips = read();
    for (const [id, entry] of Object.entries(removed)) {
      trips[id] = Object.hasOwn(trips, id) ? joined(entry, trips[id]!) : entry;
    }
    const storage = browserStorage();
    const error = storage ? writeItem(storage, BRIEF_STORAGE_KEY, JSON.stringify({ trips })) : 'unavailable';
    useBriefStore.setState({ trips, unsaved: error !== null });
  };
}

/** For tests. */
export function resetBriefStore(): void {
  useBriefStore.setState({ trips: read(), unsaved: false });
}

export function useBriefEntry(tripId: string): BriefEntry {
  return useBriefStore((s) => (Object.hasOwn(s.trips, tripId) ? s.trips[tripId]! : EMPTY));
}

export interface BriefStatus {
  /** When a copy of the brief was saved for offline reading. */
  savedAt: string | null;
  packed: number;
  total: number;
}

export function useBriefStatus(tripId: string): BriefStatus {
  const entry = useBriefEntry(tripId);
  return useMemo(
    () => ({
      savedAt: entry.saved?.savedAt ?? null,
      packed: entry.items.filter((i) => i.packed).length,
      total: entry.items.length,
    }),
    [entry],
  );
}
