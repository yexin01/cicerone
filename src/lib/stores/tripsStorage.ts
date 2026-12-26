/**
 * The stored form of the trips: one envelope under `cicerone.trips.v2`.
 *
 * `rev` counts the traveler's changes to a trip and `metaRev` changes to its metadata; both are
 * millisecond-based, so copies written by two tabs can be compared. Deletions leave a tombstone:
 * a trip is never removed merely because another copy of the data does not list it.
 */

import { z } from 'zod';
import { migrateItinerary } from '../../../shared/migrate.ts';
import { ItinerarySchema, SCHEMA_VERSION } from '../../../shared/schemas.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import type { TravelChoice } from '../trip/viewData.ts';
import { isRecord, parseJson } from './persistence.ts';

export const TRIPS_STORAGE_KEY = 'cicerone.trips.v2';
export const LEGACY_TRIPS_KEY = 'cicerone_saved_plans';
export const LEGACY_IMPORTED_KEY = 'cicerone.trips.legacyImported';
export const ENVELOPE_VERSION = 1;

const TOMBSTONE_DAYS = 30;
const MAX_TOMBSTONES = 200;

export const TripOriginSchema = z.enum(['local', 'cloud', 'shared', 'demo']);
export type TripOrigin = z.infer<typeof TripOriginSchema>;

const StoredMetaSchema = z.object({
  createdAt: z.string(),
  updatedAt: z.string(),
  lastOpenedAt: z.string().optional(),
  origin: TripOriginSchema.catch('local'),
  cloud: z
    .object({ id: z.string(), syncedAt: z.string(), shareToken: z.string().optional() })
    .optional()
    .catch(undefined),
  archived: z.boolean().optional().catch(undefined),
});

export type TripMeta = z.infer<typeof StoredMetaSchema> & {
  /** Memory only: viewed (a share link), never saved, listed or edited. */
  ephemeral?: boolean;
};

/** Choices the traveler made that later background work must respect. */
export interface TripHints {
  /** `fromId>toId` -> the travel mode they picked. */
  modes: Record<string, TravelChoice>;
  /** Activity id -> the start time they asked for. */
  pinned: Record<string, string>;
}

export const emptyHints = (): TripHints => ({ modes: {}, pinned: {} });

const ModesSchema = z
  .record(z.string(), z.enum(['walk', 'transit', 'drive', 'bicycle', 'taxi', 'other']))
  .catch({});
const PinnedSchema = z.record(z.string(), z.string()).catch({});

export interface TripVersion {
  rev: number;
  metaRev: number;
  hints: TripHints;
}

export interface TripRecord extends TripVersion {
  itinerary: Itinerary;
  meta: TripMeta;
}

/** Ids that would collide with the prototype of the plain objects used as maps. */
export const isSafeId = (id: string) => id !== '' && id !== '__proto__' && !(id in Object.prototype);

const finite = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

export function defaultMeta(itinerary: Itinerary, now: string): TripMeta {
  const createdAt = itinerary.createdAt ?? now;
  return { createdAt, updatedAt: itinerary.updatedAt ?? createdAt, lastOpenedAt: createdAt, origin: 'local' };
}

/** `null` when the entry holds nothing recognisable as a trip. */
export function readRecord(
  id: string,
  entry: unknown,
  now: string,
): (TripRecord & { /** Nothing had to be repaired. */ intact: boolean }) | null {
  if (!isRecord(entry) || !isSafeId(id)) return null;
  const strict = ItinerarySchema.safeParse(entry.itinerary);
  const itinerary = strict.success ? strict.data : migrateItinerary(entry.itinerary);
  if (!itinerary) return null;
  const meta = StoredMetaSchema.safeParse(entry.meta);
  const hints = isRecord(entry.hints) ? entry.hints : {};
  return {
    itinerary: itinerary.id === id ? itinerary : { ...itinerary, id },
    meta: meta.success ? meta.data : defaultMeta(itinerary, now),
    rev: finite(entry.rev),
    metaRev: finite(entry.metaRev),
    hints: { modes: ModesSchema.parse(hints.modes ?? {}), pinned: PinnedSchema.parse(hints.pinned ?? {}) },
    intact: strict.success && strict.data.id === id && meta.success,
  };
}

const isNewer = (entry: unknown) =>
  isRecord(entry) && isRecord(entry.itinerary) && finite(entry.itinerary.schemaVersion) > SCHEMA_VERSION;

export type Envelope =
  | {
      status: 'ok';
      /** Written by a newer version of the app: may be shown, must not be overwritten. */
      newer: boolean;
      entries: Array<[string, unknown]>;
      order: string[];
      deleted: Record<string, number>;
    }
  | { status: 'corrupt' };

export function parseEnvelope(raw: string): Envelope {
  const value = parseJson(raw);
  if (!isRecord(value) || !isRecord(value.trips)) return { status: 'corrupt' };
  const deleted = isRecord(value.deleted) ? value.deleted : {};
  return {
    status: 'ok',
    newer: finite(value.version) > ENVELOPE_VERSION || Object.values(value.trips).some(isNewer),
    entries: Object.entries(value.trips),
    order: Array.isArray(value.order) ? value.order.filter((v): v is string => typeof v === 'string') : [],
    deleted: Object.fromEntries(
      Object.entries(deleted).filter((e): e is [string, number] => typeof e[1] === 'number'),
    ),
  };
}

export function pruneTombstones(tombstones: Record<string, number>, now: number): Record<string, number> {
  const oldest = now - TOMBSTONE_DAYS * 24 * 60 * 60 * 1000;
  return Object.fromEntries(
    Object.entries(tombstones)
      .filter(([, at]) => at >= oldest)
      .sort(([, a], [, b]) => b - a)
      .slice(0, MAX_TOMBSTONES),
  );
}

/** Assembles the envelope from records that are already serialised, so unchanged trips cost nothing. */
export function formatEnvelope(
  entries: ReadonlyArray<readonly [string, string]>,
  order: string[],
  deleted: Record<string, number>,
): string {
  const trips = entries.map(([id, json]) => `${JSON.stringify(id)}:${json}`).join(',');
  return `{"version":${ENVELOPE_VERSION},"trips":{${trips}},"order":${JSON.stringify(order)},"deleted":${JSON.stringify(deleted)}}`;
}
