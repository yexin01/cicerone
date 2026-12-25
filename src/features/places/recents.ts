/**
 * The traveler's last picks, kept on this device. Only text that is ours to keep goes in: what the
 * traveler typed or pasted, and names from open data. A Google suggestion is remembered as the words
 * typed to find it, never as Google's name, address or position.
 */

import { z } from 'zod';
import { LatLngSchema, PlaceRefSchema } from '../../../shared/schemas.ts';
import type { LatLng } from '../../../shared/schemas.ts';
import { haversineMeters } from '../../../shared/engine/geo.ts';

export const RECENTS_STORAGE_KEY = 'cicerone.places.v1';
export const MAX_RECENTS = 5;
/** A recent place further from where the traveler is looking than this is not offered. */
const NEARBY_METERS = 150_000;

const RecentSchema = z.object({
  name: z.string().min(1).max(200),
  /** Second line, from open data only. */
  detail: z.string().max(200).optional(),
  ref: PlaceRefSchema.pick({ provider: true, id: true }).optional(),
  location: LatLngSchema.optional(),
  countryCode: z.string().max(3).optional(),
  /** Words to search for again, not a chosen place. */
  search: z.boolean().optional(),
});
export type Recent = z.infer<typeof RecentSchema>;

export type RecentKind = 'destination' | 'place';

const ListSchema = z
  .array(RecentSchema.nullable().catch(null))
  .catch([])
  .transform((list) => list.filter((item) => item !== null).slice(0, MAX_RECENTS));
const StoreSchema = z.object({ destination: ListSchema, place: ListSchema });
type Store = z.infer<typeof StoreSchema>;

const empty = (): Store => ({ destination: [], place: [] });

function read(): Store {
  try {
    const raw = localStorage.getItem(RECENTS_STORAGE_KEY);
    const parsed = StoreSchema.safeParse(raw ? JSON.parse(raw) : {});
    return parsed.success ? parsed.data : empty();
  } catch {
    // no storage, or somebody else's bytes under our key
    return empty();
  }
}

function write(store: Store): void {
  try {
    localStorage.setItem(RECENTS_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // a full or blocked storage only costs the shortcut
  }
}

/** Newest first. With `near`, places known to be far from it are left out. */
export function readRecents(kind: RecentKind, near?: LatLng): Recent[] {
  const list = read()[kind];
  if (!near) return list;
  return list.filter((item) => !item.location || haversineMeters(near, item.location) <= NEARBY_METERS);
}

const sameAs = (a: Recent) => (b: Recent) =>
  a.name.toLocaleLowerCase() === b.name.toLocaleLowerCase() ||
  (a.ref !== undefined && b.ref?.provider === a.ref.provider && b.ref.id === a.ref.id);

export function rememberRecent(kind: RecentKind, item: Recent): void {
  const parsed = RecentSchema.safeParse({ ...item, name: item.name.trim().slice(0, 200) });
  if (!parsed.success) return;
  const store = read();
  const same = sameAs(parsed.data);
  write({ ...store, [kind]: [parsed.data, ...store[kind].filter((r) => !same(r))].slice(0, MAX_RECENTS) });
}

export function clearRecents(kind: RecentKind): void {
  write({ ...read(), [kind]: [] });
}

/** Forgets every recent pick ("delete everything"). The returned function puts them back. */
export function clearAllRecents(): () => void {
  let kept: string | null = null;
  try {
    kept = localStorage.getItem(RECENTS_STORAGE_KEY);
    localStorage.removeItem(RECENTS_STORAGE_KEY);
  } catch {
    // no storage: nothing was kept
  }
  return () => {
    try {
      if (kept !== null) localStorage.setItem(RECENTS_STORAGE_KEY, kept);
    } catch {
      // a full or blocked storage only costs the shortcut
    }
  };
}
