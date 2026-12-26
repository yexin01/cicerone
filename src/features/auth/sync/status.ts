/** What the account menu shows about syncing. */

import type { Refusal } from './remote.ts';

export interface CloudStatus {
  /** `off`: nobody is signed in. */
  state: 'off' | 'syncing' | 'synced' | 'offline' | 'error';
  error: string | null;
  lastSyncedAt: string | null;
  /** Changes in this browser that the cloud does not have yet. */
  pending: number;
  /** Cloud trips this app cannot read, and trips the server will not take. */
  unreadable: number;
  rejected: number;
  /** Why it will not take them, if it said so. */
  refusal: Refusal | undefined;
  /** Trips that stay in this browser until added to the account. */
  localOnly: number;
  /** The profile stays in this browser since the cloud data was deleted. */
  profileLocal: boolean;
}

export const IDLE_STATUS: CloudStatus = {
  state: 'off',
  error: null,
  lastSyncedAt: null,
  pending: 0,
  unreadable: 0,
  rejected: 0,
  refusal: undefined,
  localOnly: 0,
  profileLocal: false,
};
