/** What a trip looks like in the cloud, and how two copies are compared. */

import { migrateItinerary } from '../../../../shared/migrate.ts';
import type { Itinerary } from '../../../../shared/schemas.ts';
import { sanitizeForSharing, sanitizeForStorage } from '../../../../shared/storage.ts';
import { isRecord, parseJson } from '../../../lib/stores/persistence.ts';

/**
 * The value without what PostgreSQL's jsonb refuses, which would refuse the whole document: a NUL
 * (pasted text) and half of a surrogate pair (an emoji where a text was cut to length). In JSON
 * text both are always written as an escape, and nothing else that starts like them is.
 */
export function storable<T>(value: T): T {
  const json = JSON.stringify(value);
  const clean = json.replace(/\\(?:u0000|ud[89a-f][0-9a-f]{2}|.)/g, (escape) =>
    escape.length === 6 ? '' : escape,
  );
  return clean === json ? value : (JSON.parse(clean) as T);
}

/** The stored copy of a trip. Google content never leaves the browser, however fresh it is. */
export function uploadDocument(trip: Itinerary, id: string, updatedAt: string, now: string): Itinerary {
  const clean = sanitizeForSharing(sanitizeForStorage(trip, { now }));
  return storable({ ...clean, id, updatedAt });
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

/** A short stable fingerprint (cyrb53): enough to notice a change. */
export function hashOf(text: string): string {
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
        transportToNext: undefined,
        selectedTransport: undefined,
        // Only the way the traveler chose to travel is theirs; the other modes are suggestions.
        leg: activity.leg?.preferredMode,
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

/** Fingerprint of the plan: equal for two copies that are `same` or `alike`. */
export const planPrint = (trip: Itinerary) => hashOf(canonical(essence(trip)));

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
  const dates = { ...(createdAt ? { createdAt } : {}), ...(editedAt ? { updatedAt: editedAt } : {}) };
  return { trip: { ...trip, id: localId, ...dates }, editedAt };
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
