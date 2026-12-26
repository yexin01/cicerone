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
  /** Cloud row id -> version of rows this app cannot read; they are left alone until it is loaded again. */
  unreadable: z.record(z.string(), z.string()).catch({}),
  profile: ProfileBaseSchema.optional().catch(undefined),
  /** The profile on its way to the cloud, until the answer is here. */
  profileSent: ProfileBaseSchema.optional().catch(undefined),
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

/** A store of what the traveler has in this browser. */
interface LocalStore {
  getState: () => { persistError: PersistError | null };
  subscribe: (listener: () => void) => unknown;
}

/** Why what these stores hold is not saved in this browser, if so. (Without any storage nothing is.) */
export function unsavedIn(...stores: LocalStore[]): PersistError | null {
  const errors = stores.map((store) => store.getState().persistError);
  return errors.find((error) => error && error.kind !== 'unavailable') ?? null;
}

/** Takes over which deletions another tab noted, sent or took back between two stored states. */
function followDeletions(state: SyncState, before: SyncState, after: SyncState): void {
  for (const userId of new Set([...Object.keys(before.accounts), ...Object.keys(after.accounts)])) {
    for (const kind of ['deletes', 'away'] as const) {
      const was = before.accounts[userId]?.[kind] ?? {};
      const is = after.accounts[userId]?.[kind] ?? {};
      for (const id of Object.keys({ ...was, ...is })) {
        if (is[id] === was[id]) continue;
        const mine = accountIn(state, userId)[kind];
        if (is[id] === undefined) delete mine[id];
        else mine[id] = is[id];
      }
    }
  }
}

/**
 * The state describes what `stores` hold, and is saved only while that is saved too: next to the older
 * copies that a reload brings back, it would make those look like new edits, and they would replace the
 * newer ones in the cloud.
 */
export function createSyncStateStore(
  storage: StorageLike = browserStorage() ?? createMemoryStorage(),
  stores: LocalStore[] = [],
): SyncStateStore {
  /** The latest state while it cannot be saved: this tab goes on with it. `stored` is from then. */
  let waiting: { raw: string; stored: string | null | undefined } | null = null;
  const parse = (raw: string | null | undefined): SyncState => {
    const parsed = raw ? StateSchema.safeParse(parseJson(raw)) : undefined;
    return parsed?.success ? parsed.data : emptyState();
  };
  const read = (): SyncState => {
    const stored = readItem(storage, SYNC_STORAGE_KEY);
    if (!waiting) return parse(stored);
    const state = parse(waiting.raw);
    if (stored !== waiting.stored) {
      // What another tab deleted, to make room for instance, must not come back from here.
      followDeletions(state, parse(waiting.stored), parse(stored));
      waiting = { raw: JSON.stringify(state), stored };
    }
    return state;
  };
  const save = (state: SyncState): PersistError | null => {
    const stored = readItem(storage, SYNC_STORAGE_KEY);
    const raw = JSON.stringify(state);
    const error = unsavedIn(...stores) ?? writeItem(storage, SYNC_STORAGE_KEY, raw);
    waiting = error ? { raw, stored } : null;
    return error;
  };
  const retry = () => {
    if (waiting && !unsavedIn(...stores)) save(read());
  };
  // As soon as they are saved: another tab must not see trips that do not match it.
  for (const store of stores) store.subscribe(retry);
  const update = (change: (state: SyncState) => void) => {
    const state = read();
    change(state);
    const error = save(state);
    // A deletion is noted before the trips are written without it, which is what makes room.
    if (error) queueMicrotask(retry);
    return error;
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
