/** What a trip or profile looks like in the cloud, and how two copies are compared. */

import { migrateItinerary, migrateProfile } from '../../../../shared/migrate.ts';
import { TravelerProfileSchema, createDefaultProfile } from '../../../../shared/profile.ts';
import type { MemoryItem, TravelerProfile } from '../../../../shared/profile.ts';
import type { Itinerary } from '../../../../shared/schemas.ts';
import { sanitizeForSharing, sanitizeForStorage } from '../../../../shared/storage.ts';
import { isRecord, parseJson } from '../../../lib/stores/persistence.ts';
import { getSelectedOption } from '../../../../shared/engine/transport.ts';

/** The stored copy of a trip. Google content never leaves the browser, however fresh it is. */
export function uploadDocument(trip: Itinerary, id: string, updatedAt: string, now: string): Itinerary {
  const clean = sanitizeForSharing(sanitizeForStorage(trip, { now }));
  return { ...clean, id, updatedAt };
}

/** JSON with sorted keys: the database does not keep the order keys were written in. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    isRecord(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((key) => [key, v[key]]),
        )
      : v,
  );
}

const withoutStamps = (trip: Itinerary) => ({
  ...sanitizeForSharing(trip),
  id: undefined,
  updatedAt: undefined,
  createdAt: undefined,
});

/** The plan without what the app looks up by itself (places, positions, journeys, warnings). */
function essence(trip: Itinerary) {
  const clean = withoutStamps(trip);
  return {
    ...clean,
    verifiedAt: undefined,
    generatedBy: undefined,
    logistics: {
      ...clean.logistics,
      accommodation: { ...clean.logistics.accommodation, coordinates: undefined, place: undefined },
    },
    days: clean.days.map((day) => ({
      ...day,
      activities: day.activities.map((activity) => ({
        ...activity,
        coordinates: undefined,
        place: undefined,
        verification: undefined,
        warnings: undefined,
        googleMapsUrl: undefined,
        // Only the way the traveler chose to travel is theirs.
        leg: activity.leg?.preferredMode ?? getSelectedOption(activity.leg)?.mode,
      })),
    })),
  };
}

/**
 * `same`: nothing to copy. `alike`: they differ only in looked-up data, so the newer one can win
 * without keeping a copy of the other. `different`: two real versions of the plan.
 */
export type Likeness = 'same' | 'alike' | 'different';

export function compareTrips(a: Itinerary, b: Itinerary): Likeness {
  if (canonical(withoutStamps(a)) === canonical(withoutStamps(b))) return 'same';
  return canonical(essence(a)) === canonical(essence(b)) ? 'alike' : 'different';
}

export interface RemoteTripFields {
  rowId: string;
  destination: string;
  data: unknown;
  createdAt: string | null;
}

const isoOrUndefined = (value: string | null | undefined): string | undefined => {
  const time = Date.parse(value ?? '');
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
};

/** A row as a trip with the given local id, or `null` when it holds nothing this app can read. */
export function readRemoteTrip(
  row: RemoteTripFields,
  localId: string,
): { trip: Itinerary; editedAt: string } | null {
  const data = typeof row.data === 'string' ? parseJson(row.data) : row.data;
  if (!isRecord(data) || !Array.isArray(data.days)) return null;
  const rowCreatedAt = isoOrUndefined(row.createdAt);
  // The first version's ids were `Date.now()`, which dates the trip by itself; otherwise the row does.
  const dated = /^1[5-9]\d{11}$/.test(row.rowId) ? undefined : rowCreatedAt?.slice(0, 10);
  // Handles current documents and the first version's alike, the same way local storage does.
  const trip = migrateItinerary(
    { id: row.rowId, destination: row.destination, trip_data: data },
    dated ? { fallbackDate: dated } : {},
  );
  if (!trip) return null;
  const createdAt = trip.createdAt ?? rowCreatedAt;
  const editedAt = typeof data.updatedAt === 'string' ? data.updatedAt : (createdAt ?? '');
  return { trip: { ...trip, id: localId, ...(createdAt ? { createdAt } : {}) }, editedAt };
}

const COPY_SUFFIX = / \(conflicted copy\)$/;

export function conflictTitle(trip: Itinerary): string {
  return `${(trip.title || trip.destination).replace(COPY_SUFFIX, '')} (conflicted copy)`;
}

/** ISO timestamps from different sources, compared as instants. */
export function isAfter(a: string, b: string): boolean {
  const left = Date.parse(a);
  const right = Date.parse(b);
  if (Number.isNaN(left)) return false;
  return Number.isNaN(right) || left > right;
}

/* ------------------------------------------------------------------ */
/* Traveler profile                                                    */
/* ------------------------------------------------------------------ */

const profileContent = (profile: TravelerProfile) => canonical({ ...profile, updatedAt: undefined });

/** A short stable fingerprint (cyrb53): enough to notice a change. */
export function profileHash(profile: TravelerProfile): string {
  const text = profileContent(profile);
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** Whether there is anything in it that a fresh profile does not have. */
export function hasSubstance(profile: TravelerProfile): boolean {
  return profileContent(profile) !== profileContent(createDefaultProfile());
}

/** `null` when the stored value holds nothing of a profile. */
export function readRemoteProfile(data: unknown): TravelerProfile | null {
  const strict = TravelerProfileSchema.safeParse(data);
  if (strict.success) return strict.data;
  const migrated = migrateProfile(data);
  return hasSubstance(migrated) ? migrated : null;
}

const MAX_MEMORIES = 200;

/** `winner` plus the memories only `loser` has, so joining two devices forgets nothing learned. */
export function keepMemories(winner: TravelerProfile, loser: TravelerProfile): TravelerProfile {
  const key = (memory: MemoryItem) => memory.text.trim().toLowerCase();
  const ids = new Set(winner.memories.map((m) => m.id));
  const texts = new Set(winner.memories.map(key));
  const extra = loser.memories.filter((m) => !ids.has(m.id) && !texts.has(key(m)));
  if (extra.length === 0) return winner;
  return { ...winner, memories: [...winner.memories, ...extra].slice(0, MAX_MEMORIES) };
}
