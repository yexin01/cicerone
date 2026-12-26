/**
 * Backup files: every trip as JSON, and the way back in. A restore never overwrites: a trip that is
 * already here is left alone, and a different version of one is added beside it.
 */

import { isValidDate } from '../../../shared/engine/time.ts';
import { migrateItinerary } from '../../../shared/migrate.ts';
import { ItinerarySchema, type Itinerary } from '../../../shared/schemas.ts';
import { sanitizeForSharing } from '../../../shared/storage.ts';

const VERSION = 1;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** More than a browser has room for: it only keeps a file of a million nothings from being read. */
const MAX_TRIPS = 5_000;
const FROM_BACKUP = / \(from backup\)$/;

export function buildBackup(trips: readonly Itinerary[], now: Date = new Date()): string {
  return JSON.stringify(
    {
      app: 'cicerone',
      kind: 'trip-backup',
      version: VERSION,
      exportedAt: now.toISOString(),
      // map data with an expiry date does not go into a file
      trips: trips.map(sanitizeForSharing),
    },
    null,
    1,
  );
}

export const backupFileName = (today: string): string => `cicerone-trips-${today}.json`;

export type BackupRead =
  { ok: true; trips: Itinerary[]; unreadable: number } | { ok: false; problem: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** This app's backups, the first version's saved list, or one trip on its own. */
function entries(data: unknown): unknown[] | string {
  if (Array.isArray(data)) return data as unknown[];
  if (isRecord(data)) {
    if (data.app === 'cicerone' && data.kind === 'trip-backup') {
      if (typeof data.version === 'number' && data.version > VERSION) {
        return 'This backup was made by a newer version of Cicerone. Reload the app, then try again.';
      }
      return Array.isArray(data.trips)
        ? (data.trips as unknown[])
        : 'This backup is damaged: it holds no list of trips.';
    }
    if ('days' in data) return [data];
  }
  return 'That file does not hold Cicerone trips.';
}

const datesAreReal = (trip: Itinerary) =>
  trip.days.every((day) => isValidDate(day.date)) &&
  (trip.startDate === undefined || isValidDate(trip.startDate));

/** A trip the app can show, or `null`. */
function readTrip(raw: unknown): Itinerary | null {
  const strict = ItinerarySchema.safeParse(raw);
  if (strict.success && datesAreReal(strict.data)) return strict.data;
  const migrated = migrateItinerary(raw);
  return migrated && datesAreReal(migrated) ? migrated : null;
}

export function readBackup(text: string): BackupRead {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return { ok: false, problem: 'That file is damaged or is not a backup: it could not be read.' };
  }
  const list: unknown[] | string = entries(data);
  if (typeof list === 'string') return { ok: false, problem: list };
  if (list.length > MAX_TRIPS) return { ok: false, problem: `That file holds more than ${MAX_TRIPS} trips.` };

  const trips: Itinerary[] = [];
  let unreadable = 0;
  for (const raw of list) {
    const trip = readTrip(raw);
    if (trip) trips.push(trip);
    else unreadable += 1;
  }
  return { ok: true, trips, unreadable };
}

/** What a later check of places and routes may add or change; not part of the traveler's plan. */
const LOOKED_UP = new Set([
  'createdAt',
  'updatedAt',
  'verifiedAt',
  'generatedBy',
  'center',
  'countryCode',
  'timeZone',
  'coverImageUrl',
  'sources',
  'leg',
  'warnings',
  'coordinates',
  'place',
  'verification',
  'googleMapsUrl',
  'imageUrl',
  'priceDetail',
  'links',
  'transportToNext',
  'selectedTransport',
]);

function plan(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plan);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .filter((key) => !LOOKED_UP.has(key) && value[key] !== undefined)
      .map((key) => [key, plan(value[key])]),
  );
}

/** Equal for two copies of the same plan, whatever their ids. */
function fingerprint(trip: Itinerary): string {
  return JSON.stringify(
    plan({ ...sanitizeForSharing(trip), id: '', title: trip.title.replace(FROM_BACKUP, '') }),
  );
}

export interface RestorePlan {
  add: Itinerary[];
  /** Trips of the file that are already here. */
  duplicates: number;
}

export function planRestore(incoming: readonly Itinerary[], existing: readonly Itinerary[]): RestorePlan {
  const known = new Set(existing.map(fingerprint));
  const ids = new Set(existing.map((trip) => trip.id));
  const add: Itinerary[] = [];
  let duplicates = 0;
  for (const trip of incoming) {
    const print = fingerprint(trip);
    if (known.has(print)) {
      duplicates += 1;
      continue;
    }
    known.add(print);
    // a trip that has changed since the backup: both are kept, and told apart by name
    const changed = ids.has(trip.id);
    add.push(
      changed && !FROM_BACKUP.test(trip.title)
        ? { ...trip, title: `${trip.title || trip.destination} (from backup)` }
        : trip,
    );
    ids.add(trip.id);
  }
  return { add, duplicates };
}
