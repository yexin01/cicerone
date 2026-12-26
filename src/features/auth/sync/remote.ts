/** The cloud as the sync sees it. `supabaseRemote.ts` implements it; tests use a fake. */

import type { TravelerProfile } from '../../../../shared/profile.ts';
import type { Itinerary } from '../../../../shared/schemas.ts';

export interface TripRow {
  rowId: string;
  /** The trip's id in the browser that uploaded it; `null` for rows of the first version. */
  clientId: string | null;
  /** The server's version stamp. Compared for equality only. */
  version: string;
  deletedAt: string | null;
  archived: boolean;
  schemaVersion: number;
  /** Set while a short link to the trip is open. */
  shareToken: string | null;
}

export interface TripDoc extends TripRow {
  destination: string;
  data: unknown;
  createdAt: string | null;
}

export interface TripUpload {
  destination: string;
  data: Itinerary;
  archived: boolean;
}

export interface ProfileRow {
  data: unknown;
  version: string;
}

/**
 * Writes return the new version, or `null` when nothing was written because the cloud moved on
 * (another device created the row first, or changed it since the version given). Read again, then
 * decide.
 */
export interface RemoteStore {
  listTrips: () => Promise<TripRow[]>;
  /**
   * Whether `listTrips` found the table of the app's first version, which has no place for versions
   * or deletions: its trips can be read, and nothing may be written until it is updated.
   */
  readOnly?: () => boolean;
  getTrips: (rowIds: string[]) => Promise<TripDoc[]>;
  insertTrip: (rowId: string, clientId: string, upload: TripUpload) => Promise<string | null>;
  updateTrip: (rowId: string, version: string, upload: TripUpload) => Promise<string | null>;
  /** Leaves a marker with no content, so other devices remove their copy too. */
  deleteTrip: (rowId: string, version: string, deletedAt: string) => Promise<string | null>;
  getProfile: () => Promise<ProfileRow | null>;
  insertProfile: (profile: TravelerProfile) => Promise<string | null>;
  updateProfile: (version: string, profile: TravelerProfile) => Promise<string | null>;
  /** Removes every row this account has. */
  purge: () => Promise<void>;
}

/**
 * `offline`: no answer. `auth`: the session is not accepted. `setup`: tables or grants are missing.
 * `rejected`: this write can never succeed as it is. `server`: try again later.
 */
export type RemoteErrorKind = 'offline' | 'auth' | 'setup' | 'rejected' | 'server';

/** Why a write was refused, if it is something to act on: too large, or no room left in the account. */
export type Refusal = 'size' | 'space';

export class RemoteError extends Error {
  readonly kind: RemoteErrorKind;
  readonly refusal: Refusal | undefined;

  constructor(kind: RemoteErrorKind, message: string, refusal?: Refusal) {
    super(message);
    this.name = 'RemoteError';
    this.kind = kind;
    this.refusal = refusal;
  }
}
