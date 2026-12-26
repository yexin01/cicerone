/**
 * What this device remembers about syncing, under `cicerone.sync.v1`.
 *
 * A trip is only ever removed, here or in the cloud, because of a recorded deletion: a trip that is
 * merely missing from one side is copied over from the other. Losing this state is therefore safe.
 */

import { z } from 'zod';
import { TravelerProfileSchema } from '../../../../shared/profile.ts';
import { browserStorage, createMemoryStorage, parseJson } from '../../../lib/stores/persistence.ts';
import { readItem, writeItem } from '../../../lib/stores/persistence.ts';
import type { PersistError, StorageLike } from '../../../lib/stores/persistence.ts';

export const SYNC_STORAGE_KEY = 'cicerone.sync.v1';

const LinkSchema = z.object({
  rowId: z.string(),
  /** The server's version stamp last seen, kept verbatim and only compared for equality. */
  version: z.string(),
  /** `meta.updatedAt` of the local trip that matches that version; anything else is a new edit. */
  localUpdatedAt: z.string(),
  archived: z.boolean(),
  /**
   * `deleted`: the trip is deleted in the cloud. `detached`: kept in this browser only.
   * `rejected`: the server refused it; it is tried again once it changes, or there may be room.
   */
  state: z.enum(['live', 'deleted', 'detached', 'rejected']),
  refusal: z.enum(['size', 'space']).optional().catch(undefined),
  /** Fingerprint of the plan in the cloud at that version: a new version of the same plan is no edit. */
  print: z.string().optional(),
});
export type TripLink = z.infer<typeof LinkSchema>;

/** A write that has not been answered. If the answer never comes, this tells what is its result. */
const SentSchema = LinkSchema.omit({ version: true, state: true, refusal: true }).extend({
  /** Set when it was a deletion. */
  deletedAt: z.string().optional(),
});
export type SentTrip = z.infer<typeof SentSchema>;

/** What the profile looked like when both sides last agreed. Fingerprints only, no content. */
const ProfileBaseSchema = z.object({
  version: z.string(),
  hash: z.string(),
  /** Each field, so that only what one side changed is taken from it. */
  fields: z.record(z.string(), z.string()).catch({}),
  /** Memory ids and hashed taste names: one that is missing on a side was removed there. */
  memories: z.array(z.string()).catch([]),
  tastes: z.array(z.string()).catch([]),
  wipedAt: z.string().optional().catch(undefined),
  /** The cloud copy was deleted with the cloud data: it is not sent again unasked. */
  detached: z.boolean().optional().catch(undefined),
});
export type ProfileBase = z.infer<typeof ProfileBaseSchema>;

const AccountSchema = z.object({
  /** Local trip id -> what was last synced. */
  trips: z.record(z.string(), LinkSchema).catch({}),
  /** Local trip id -> when it was deleted here, not yet sent. */
  deletes: z.record(z.string(), z.string()).catch({}),
  /** Local trip id -> when it was deleted here while this account was not signed in. Not sent. */
  away: z.record(z.string(), z.string()).catch({}),
  /** Local trip id -> writes on their way, latest last. */
  sent: z.record(z.string(), z.array(SentSchema)).catch({}),
  /** Cloud row id -> version of rows this app cannot read; they are left alone. */
  unreadable: z.record(z.string(), z.string()).catch({}),
  profile: ProfileBaseSchema.optional().catch(undefined),
  /** This account's profile, kept while another one uses the browser: it has changes not yet sent. */
  aside: TravelerProfileSchema.optional().catch(undefined),
  lastSyncedAt: z.string().optional().catch(undefined),
});
export type AccountSync = z.infer<typeof AccountSchema>;

const StateSchema = z.object({
  version: z.literal(1),
  /** The account signed in on this device; deletions are recorded for it. */
  active: z.string().nullable().catch(null),
  /** Local trip id -> account. A trip is never uploaded to a different account. */
  owners: z.record(z.string(), z.string()).catch({}),
  profileOwner: z.string().optional().catch(undefined),
  accounts: z.record(z.string(), AccountSchema).catch({}),
});
export type SyncState = z.infer<typeof StateSchema>;

export const emptyState = (): SyncState => ({ version: 1, active: null, owners: {}, accounts: {} });
export const emptyAccount = (): AccountSync => ({
  trips: {},
  deletes: {},
  away: {},
  sent: {},
  unreadable: {},
});

export const accountIn = (state: SyncState, userId: string): AccountSync =>
  (state.accounts[userId] ??= emptyAccount());

export interface SyncStateStore {
  read: () => SyncState;
  /** Who deletions made from now on belong to: the account signed in, or nobody. */
  setActive: (userId: string | null) => void;
  /**
   * Reads what is stored, applies the change and writes it back, so writers do not undo each other.
   * Returns why it could not be saved, if so.
   */
  update: (change: (state: SyncState) => void) => PersistError | null;
  /** `update` for the part belonging to one account. */
  updateAccount: (userId: string, change: (account: AccountSync, state: SyncState) => void) => void;
  account: (userId: string) => AccountSync;
}

export function createSyncStateStore(
  storage: StorageLike = browserStorage() ?? createMemoryStorage(),
): SyncStateStore {
  const read = (): SyncState => {
    const raw = readItem(storage, SYNC_STORAGE_KEY);
    const parsed = raw ? StateSchema.safeParse(parseJson(raw)) : undefined;
    return parsed?.success ? parsed.data : emptyState();
  };
  const update = (change: (state: SyncState) => void) => {
    const state = read();
    change(state);
    return writeItem(storage, SYNC_STORAGE_KEY, JSON.stringify(state));
  };
  return {
    read,
    update,
    setActive: (userId) => {
      if (read().active === userId) return;
      update((state) => {
        state.active = userId;
      });
    },
    updateAccount: (userId, change) => void update((state) => change(accountIn(state, userId), state)),
    account: (userId) => read().accounts[userId] ?? emptyAccount(),
  };
}
