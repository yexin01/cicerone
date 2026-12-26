/**
 * One pass of local-first sync: the browser's trips and profile against the cloud. `decide.ts` says
 * what to do; this carries it out, one trip at a time, so one bad row cannot hold up the others.
 *
 * The traveler keeps working while it runs, here and in other tabs. So after every answer the storage
 * is read again, and each decision is carried out in the same tick as it is made.
 */

import { newId } from '../../../../shared/id.ts';
import { createDefaultProfile } from '../../../../shared/profile.ts';
import { TravelPreferencesSchema, SCHEMA_VERSION } from '../../../../shared/schemas.ts';
import type { Itinerary, TravelPreferences } from '../../../../shared/schemas.ts';
import type { TravelerProfile } from '../../../../shared/profile.ts';
import type { createProfileStore } from '../../../lib/stores/profile.ts';
import type { createTripsStore, TripMeta } from '../../../lib/stores/trips.ts';
import { isRecord } from '../../../lib/stores/persistence.ts';
import type { PersistError } from '../../../lib/stores/persistence.ts';
import { isSafeId } from '../../../lib/stores/tripsStorage.ts';
import { carryViewData } from '../../../lib/trip/viewData.ts';
import {
  compareTrips,
  conflictTitle,
  isAfter,
  planPrint,
  readRemoteTrip,
  storable,
  uploadDocument,
} from './content.ts';
import { decide, isDirty, settledLink } from './decide.ts';
import {
  hasArrived,
  hasSubstance,
  mergeProfiles,
  profileBase,
  profileHash,
  readRemoteProfile,
} from './profileMerge.ts';
import { RemoteError } from './remote.ts';
import type { Refusal, RemoteStore, TripDoc, TripRow, TripUpload } from './remote.ts';
import { accountIn, unsavedIn } from './state.ts';
import type { ProfileBase, SentTrip, SyncStateStore, TripLink } from './state.ts';

export type TripsStore = ReturnType<typeof createTripsStore>;
export type ProfileStore = ReturnType<typeof createProfileStore>;

export interface SyncDeps {
  userId: string;
  remote: RemoteStore;
  trips: TripsStore;
  profile: ProfileStore;
  state: SyncStateStore;
  now?: () => Date;
  /** How long a deletion stays local, so that Undo does not have to travel. */
  undoWindowMs?: number;
  /** Try again what the server refused and what this app could not read: the reason may be gone. */
  retryFailed?: boolean;
  signal?: AbortSignal | undefined;
}

export interface SyncReport {
  /** Copies made because both sides had changed. */
  conflicts: Array<{ tripId: string; copyId: string; title: string }>;
  /** Trips removed because they were deleted elsewhere, with the way back. */
  removed: Array<{ title: string; restore: () => void }>;
  /** Ids that came from the cloud, and ids whose content was replaced by it. */
  added: string[];
  /** Those of `added` that were deleted in this browser while the account was not signed in. */
  returned: string[];
  updated: string[];
  uploaded: number;
  /** Cloud rows this app cannot read. */
  unreadable: number;
  /** Trips the server refuses as they are, and why, if it gave a reason that applies to all. */
  rejected: number;
  refusal: Refusal | undefined;
  /** Something changed while syncing: run another pass. */
  again: boolean;
  /** A deletion is waiting out its undo window. */
  wakeInMs: number | null;
  /** Part of the pass failed in a way worth retrying; the rest was synced. */
  failure: RemoteError | LocalStorageError | null;
}

/** This has to wait until this browser can store something again, or runs the newest version. */
export class LocalStorageError extends Error {
  readonly kind: PersistError['kind'];
  constructor(error: PersistError) {
    super(error.message);
    this.kind = error.kind;
  }
}

const DEFAULT_UNDO_WINDOW_MS = 10_000;
const FETCH_CHUNK = 20;
/** Unanswered writes remembered per trip: one arriving late must be recognised as well. */
const MAX_SENT = 5;

const READ_ONLY_MESSAGE =
  'Trips from your account are shown here, but changes are only saved in this browser until this server is updated.';
const NO_PROFILES_MESSAGE =
  'Your trips are synced. Your travel profile is only saved in this browser until this server is updated.';
const PROFILE_REFUSED_MESSAGE =
  'Your trips are synced. The server did not accept your travel profile, so it is only saved in this browser.';

interface Saved {
  trip: Itinerary;
  meta: TripMeta;
}

interface Cloud {
  trip: Itinerary;
  editedAt: string;
  /** Fingerprint of the plan. */
  print: string;
}

/** No connection, sign-in or tables, or not our data any more: no other trip would fare better. */
const stopsSync = (error: unknown) =>
  (error instanceof LocalStorageError && error.kind === 'newer_version') ||
  (error instanceof DOMException && error.name === 'AbortError') ||
  (error instanceof RemoteError && !['rejected', 'server'].includes(error.kind));

const own = <T>(map: Record<string, T>, id: string): T | undefined =>
  Object.hasOwn(map, id) ? map[id] : undefined;

function savedTrip(trips: TripsStore, id: string): Saved | null {
  const s = trips.getState();
  const trip = own(s.trips, id);
  const meta = own(s.meta, id);
  return trip && meta && !meta.ephemeral ? { trip, meta } : null;
}

const archivedOf = (saved: Saved) => saved.meta.archived ?? false;

/** Saved trips that belong to this account or to nobody yet. */
export function ownTripIds({ trips, state, userId }: Pick<SyncDeps, 'trips' | 'state' | 'userId'>): string[] {
  const { owners } = state.read();
  return trips.getState().order.filter((id) => {
    const owner = own(owners, id);
    return savedTrip(trips, id) !== null && (owner === undefined || owner === userId);
  });
}

/** Records that the trips in this browser are now this account's. */
export function claimTrips(deps: Pick<SyncDeps, 'trips' | 'state' | 'userId'>): void {
  const ids = ownTripIds(deps);
  deps.state.update((s) => {
    for (const id of ids) s.owners[id] = deps.userId;
  });
}

/** Local changes the cloud does not have yet. */
export function pendingChanges(deps: Pick<SyncDeps, 'trips' | 'profile' | 'state' | 'userId'>): number {
  const account = deps.state.account(deps.userId);
  let pending = Object.keys(account.deletes).length;
  for (const id of ownTripIds(deps)) {
    const saved = savedTrip(deps.trips, id)!;
    const link = own(account.trips, id);
    const local = { updatedAt: saved.meta.updatedAt, archived: archivedOf(saved) };
    if (!link || link.state === 'deleted') pending += 1;
    else if (link.state !== 'detached' && isDirty(local, link)) pending += 1;
  }
  const owner = deps.state.read().profileOwner;
  if (owner === undefined || owner === deps.userId) {
    const base = account.profile;
    if (profileUnsent(deps.profile.getState().profile, base) && !base?.detached) pending += 1;
  }
  return pending;
}

/** Whether the profile says something its account does not hold. */
const profileUnsent = (local: TravelerProfile, base: ProfileBase | undefined): boolean =>
  base?.version
    ? profileHash(local) !== base.hash
    : // While the account holds none, only something to say or a "delete everything" counts.
      hasSubstance(local) || (base !== undefined && local.wipedAt !== base.wipedAt);

/** Saved trips that sync leaves in this browser: another account's, or kept after deleting data. */
export function localOnlyTrips(deps: Pick<SyncDeps, 'trips' | 'state' | 'userId'>): string[] {
  const mine = new Set(ownTripIds(deps));
  const account = deps.state.account(deps.userId);
  return deps.trips
    .getState()
    .order.filter(
      (id) =>
        savedTrip(deps.trips, id) !== null && (!mine.has(id) || own(account.trips, id)?.state === 'detached'),
    );
}

/** Whether the profile stays in this browser since the cloud data was deleted. */
export function profileStaysLocal(deps: Pick<SyncDeps, 'profile' | 'state' | 'userId'>): boolean {
  const base = deps.state.account(deps.userId).profile;
  return base?.detached === true && hasSubstance(deps.profile.getState().profile);
}

/** The traveler asked: upload what is only here to this account after all. */
export function adoptLocalTrips(deps: Pick<SyncDeps, 'trips' | 'state' | 'userId'>): void {
  const ids = localOnlyTrips(deps);
  deps.state.updateAccount(deps.userId, (account, s) => {
    for (const id of ids) {
      s.owners[id] = deps.userId;
      delete account.trips[id];
    }
    if (account.profile?.detached) delete account.profile;
  });
}

/**
 * Forgets what was synced after the account's cloud data was deleted: the trips stay here and are
 * not uploaded again unless the traveler adds them.
 */
export function detachAll(deps: Pick<SyncDeps, 'trips' | 'profile' | 'state' | 'userId'>): void {
  const ids = ownTripIds(deps);
  deps.state.updateAccount(deps.userId, (account, s) => {
    account.trips = {};
    account.deletes = {};
    account.away = {};
    account.sent = {};
    delete account.profileSent;
    account.unreadable = {};
    delete account.lastSyncedAt;
    for (const id of ids) {
      const saved = savedTrip(deps.trips, id)!;
      s.owners[id] = deps.userId;
      account.trips[id] = {
        rowId: '',
        version: '',
        localUpdatedAt: saved.meta.updatedAt,
        archived: archivedOf(saved),
        state: 'detached',
      };
    }
    account.profile = { ...profileBase(deps.profile.getState().profile, ''), detached: true };
  });
  for (const id of ids) deps.trips.getState().setTripMeta(id, { cloud: undefined });
}

/**
 * Whether another account has signed in, in another tab, before this one heard of it. Requests are
 * signed for that one now, to whom this account's rows do not exist.
 */
export function someoneElse({ state, userId }: Pick<SyncDeps, 'state' | 'userId'>): boolean {
  const { active } = state.read();
  return active !== null && active !== userId;
}

export async function syncOnce(deps: SyncDeps): Promise<SyncReport> {
  const { userId, remote, trips, state, signal } = deps;
  const clock = deps.now ?? (() => new Date());
  const undoWindowMs = deps.undoWindowMs ?? DEFAULT_UNDO_WINDOW_MS;
  const report: SyncReport = {
    conflicts: [],
    removed: [],
    added: [],
    returned: [],
    updated: [],
    uploaded: 0,
    unreadable: 0,
    rejected: 0,
    refusal: undefined,
    again: false,
    wakeInMs: null,
    failure: null,
  };

  const checkStopped = () => {
    if (signal?.aborted || someoneElse(deps)) throw new DOMException('Sync was stopped.', 'AbortError');
  };
  const refresh = () => {
    trips.getState().syncFromStorage();
    const error = trips.getState().persistError;
    // A newer app version owns the stored data. (With a full storage this tab goes on in memory.)
    if (error?.kind === 'newer_version') throw new LocalStorageError(error);
  };
  /** The answer to a write. Another tab may have changed or deleted something in the meantime. */
  const answerTo = async <T>(write: Promise<T>): Promise<T> => {
    try {
      return await write;
    } finally {
      refresh();
    }
  };

  checkStopped();
  refresh();
  claimTrips(deps);
  takeOverProfile(deps);

  const linkOf = (id: string) => savedTrip(trips, id)?.meta.cloud?.shareToken;
  const linksBefore = new Map(trips.getState().order.map((id) => [id, linkOf(id)]));
  const rows = await remote.listTrips();
  // Trips of the first version's table are shown; what changes here waits until it is updated.
  const readOnly = remote.readOnly?.() ?? false;
  checkStopped();
  refresh();

  /* Which row belongs to which local trip ------------------------------------------------ */

  const before = state.account(userId);
  const linkedRows = new Map(Object.entries(before.trips).map(([id, link]) => [link.rowId, id]));
  const rowFor = new Map<string, TripRow>();
  const preferred = (a: TripRow, b: TripRow, rowId: string | undefined) => {
    if (a.rowId === rowId || b.rowId === rowId) return a.rowId === rowId;
    if ((a.deletedAt === null) !== (b.deletedAt === null)) return a.deletedAt === null;
    return isAfter(a.version, b.version);
  };
  for (const row of rows) {
    const id = linkedRows.get(row.rowId) ?? row.clientId ?? row.rowId;
    if (!isSafeId(id)) continue;
    const other = rowFor.get(id);
    if (!other || preferred(row, other, own(before.trips, id)?.rowId)) rowFor.set(id, row);
  }

  const mine = new Set(ownTripIds(deps));
  const ids = new Set([
    ...mine,
    ...Object.keys(before.trips),
    ...Object.keys(before.deletes),
    ...rowFor.keys(),
  ]);

  /* Fetch what changed ------------------------------------------------------------------- */

  const unreadable = new Map<string, string>();
  const wanted = new Set<string>();
  for (const [id, row] of rowFor) {
    if (row.deletedAt !== null) continue;
    const failedBefore = !deps.retryFailed && own(before.unreadable, row.rowId) === row.version;
    if (row.schemaVersion > SCHEMA_VERSION || failedBefore) {
      unreadable.set(row.rowId, row.version);
      continue;
    }
    const link = own(before.trips, id);
    const unchanged =
      link && link.rowId === row.rowId && link.version === row.version && link.state !== 'detached';
    // A trip that is missing here although nobody deleted it is fetched again.
    if (unchanged && (mine.has(id) || Object.hasOwn(before.deletes, id))) continue;
    wanted.add(row.rowId);
  }

  const docs = new Map<string, TripDoc>();
  for (let i = 0; i < wanted.size; i += FETCH_CHUNK) {
    for (const doc of await remote.getTrips([...wanted].slice(i, i + FETCH_CHUNK))) {
      docs.set(doc.rowId, doc);
    }
    checkStopped();
  }
  refresh();

  /* Carrying out ------------------------------------------------------------------------- */

  const record = (id: string, link: TripLink) =>
    state.updateAccount(userId, (account, s) => {
      account.trips[id] = link;
      delete account.sent[id];
      // A deletion made while this trip was being synced must still be sent.
      if (savedTrip(trips, id)) delete account.deletes[id];
      if (link.state === 'live') s.owners[id] = userId;
    });

  /** Before every write: the tab may be closed, or the connection lost, before the answer is here. */
  const noteSent = (id: string, write: SentTrip) =>
    state.updateAccount(userId, (account) => {
      account.sent[id] = [...(account.sent[id] ?? []), write].slice(-MAX_SENT);
    });
  /** The answer: another device was first. Read again, then decide. */
  const notDone = (id: string) => {
    state.updateAccount(userId, (account) => {
      account.sent[id] = (account.sent[id] ?? []).slice(0, -1);
    });
    report.again = true;
  };

  const cloudMeta = (id: string, rowId: string) => {
    const cloud = savedTrip(trips, id)?.meta.cloud;
    const shareToken = cloud?.id === rowId ? cloud.shareToken : undefined;
    trips.getState().setTripMeta(id, {
      cloud: { id: rowId, syncedAt: clock().toISOString(), ...(shareToken ? { shareToken } : {}) },
    });
  };

  const liveLink = (row: Pick<TripRow, 'rowId' | 'version'>, saved: Saved, print?: string): TripLink => ({
    rowId: row.rowId,
    version: row.version,
    localUpdatedAt: saved.meta.updatedAt,
    archived: archivedOf(saved),
    state: 'live',
    ...(print === undefined ? {} : { print }),
  });

  async function upload(id: string, row: TripRow | undefined, saved: Saved, cloud?: Cloud): Promise<void> {
    if (readOnly) {
      if (row && cloud) record(id, { ...liveLink(row, saved, cloud.print), localUpdatedAt: '' });
      return;
    }
    const data = uploadDocument(saved.trip, id, saved.meta.updatedAt, clock().toISOString());
    const payload: TripUpload = {
      destination: data.destination,
      data,
      archived: archivedOf(saved),
    };
    const rowId = row?.rowId ?? newId('trip');
    const print = planPrint(data);
    noteSent(id, { rowId, print, localUpdatedAt: saved.meta.updatedAt, archived: archivedOf(saved) });
    let version: string | null;
    try {
      version = await answerTo(
        row ? remote.updateTrip(row.rowId, row.version, payload) : remote.insertTrip(rowId, id, payload),
      );
    } catch (error) {
      if (!(error instanceof RemoteError) || error.kind !== 'rejected') throw error;
      const agreed = row && own(state.account(userId).trips, id)?.print;
      record(id, {
        ...liveLink({ rowId, version: row?.version ?? '' }, saved, agreed),
        state: 'rejected',
        refusal: error.refusal,
      });
      return;
    }
    if (version === null) {
      notDone(id);
      return;
    }
    if (savedTrip(trips, id)) cloudMeta(id, rowId);
    record(id, liveLink({ rowId, version }, saved, print));
    report.uploaded += 1;
  }

  function download(id: string, row: TripRow, cloud: Cloud): void {
    let incoming = cloud.trip;
    if (savedTrip(trips, id)) {
      const owner = own(state.read().owners, id);
      // It appeared here since the decision was made: decide again with it.
      if (owner === undefined || owner === userId) {
        report.again = true;
        return;
      }
      // Another account's trip in this browser has the same id: this one gets its own.
      incoming = { ...incoming, id: newId('trip') };
    }
    const [added] = trips.getState().importTrips([incoming], { origin: 'cloud' }).imported;
    if (!added) return;
    if (row.archived) trips.getState().setTripMeta(added, { archived: true });
    cloudMeta(added, row.rowId);
    // Read before: adding the trip ended its deletion.
    if (Object.hasOwn(before.away, id)) report.returned.push(added);
    state.updateAccount(userId, (account, s) => {
      delete account.trips[id];
      delete account.deletes[id];
      delete account.sent[id];
      account.trips[added] = liveLink(row, savedTrip(trips, added)!, cloud.print);
      s.owners[added] = userId;
    });
    report.added.push(added);
  }

  /** Both sides hold the same plan now. Whether it is archived was changed here if they still differ. */
  function linkUp(id: string, row: TripRow, cloud: Cloud, link: TripLink | null): void {
    const met = link !== null && link.state !== 'detached' && link.state !== 'deleted';
    if (!met && archivedOf(savedTrip(trips, id)!) !== row.archived) {
      trips.getState().setTripMeta(id, { archived: row.archived });
    }
    cloudMeta(id, row.rowId);
    const saved = savedTrip(trips, id)!;
    record(id, { ...liveLink(row, saved, cloud.print), archived: row.archived });
    if (archivedOf(saved) !== row.archived) report.again = true;
  }

  function applyCloud(id: string, row: TripRow, saved: Saved, cloud: Cloud, link: TripLink | null): void {
    if (compareTrips(saved.trip, cloud.trip) !== 'same') {
      // Positions and journeys already looked up for unchanged stops are kept.
      const next = carryViewData(cloud.trip, saved.trip);
      trips.getState().replaceTrip(id, next, { history: false, editedAt: cloud.editedAt || undefined });
      report.updated.push(id);
    }
    linkUp(id, row, cloud, link);
  }

  function keepCopy(originalId: string, trip: Itinerary): void {
    const title = conflictTitle(trip);
    // Not while it cannot be saved: after every reload the same conflict would add one more to the list.
    const checkSaved = () => {
      const error = unsavedIn(trips);
      if (error) throw new LocalStorageError(error);
    };
    checkSaved();
    const copyId = trips.getState().createTrip({ ...trip, id: newId('trip'), title });
    try {
      checkSaved();
    } catch (error) {
      trips.getState().deleteTrip(copyId);
      throw error;
    }
    state.update((s) => {
      s.owners[copyId] = userId;
    });
    report.conflicts.push({ tripId: originalId, copyId, title });
    report.again = true;
  }

  function removeLocal(id: string, row: TripRow, saved: Saved, announce: boolean): void {
    const { restore } = trips.getState().deleteTrip(id);
    state.updateAccount(userId, (account) => {
      account.trips[id] = { ...liveLink(row, saved), state: 'deleted' };
      delete account.deletes[id];
    });
    if (announce) {
      report.removed.push({ title: saved.trip.title || saved.trip.destination, restore });
    }
  }

  async function syncTrip(id: string): Promise<void> {
    const row = rowFor.get(id);
    if (row && unreadable.has(row.rowId)) return;

    let cloud: Cloud | null = null;
    if (row && row.deletedAt === null && wanted.has(row.rowId)) {
      const doc = docs.get(row.rowId);
      if (!doc) {
        report.again = true;
        return;
      }
      const readable = readRemoteTrip(doc, id);
      if (!readable) {
        unreadable.set(row.rowId, row.version);
        return;
      }
      cloud = { ...readable, print: planPrint(readable.trip) };
    }

    const account = state.account(userId);
    const known = own(account.trips, id) ?? null;
    let link = row ? settledLink(known, own(account.sent, id) ?? [], row, cloud?.print) : known;
    let saved = mine.has(id) ? savedTrip(trips, id) : null;
    // Archiving is a change of its own: the side that did it since both last agreed is right.
    if (
      saved &&
      row?.deletedAt === null &&
      (link?.state === 'live' || link?.state === 'rejected') &&
      archivedOf(saved) === link.archived &&
      row.archived !== link.archived
    ) {
      trips.getState().setTripMeta(id, { archived: row.archived });
      saved = savedTrip(trips, id)!;
    }
    if (link && link !== known)
      record(id, row?.deletedAt === null ? { ...link, archived: row.archived } : link);
    if (deps.retryFailed && link?.state === 'rejected') link = { ...link, localUpdatedAt: '' };

    const pendingDelete = own(account.deletes, id) ?? null;
    const action = decide({
      local: saved ? { updatedAt: saved.meta.updatedAt, archived: archivedOf(saved) } : null,
      link,
      remote: row
        ? {
            version: row.version,
            deletedAt: row.deletedAt,
            archived: row.archived,
            ...(cloud ? { editedAt: cloud.editedAt } : {}),
            ...(cloud && saved
              ? {
                  likeness: compareTrips(
                    uploadDocument(saved.trip, id, saved.meta.updatedAt, clock().toISOString()),
                    cloud.trip,
                  ),
                }
              : {}),
          }
        : null,
      pendingDelete,
      now: clock().getTime(),
      undoWindowMs,
    });

    const needsCloud = ['link', 'download', 'apply', 'conflict'].includes(action.kind);
    if (needsCloud && !cloud) {
      report.again = true;
      return;
    }

    switch (action.kind) {
      case 'none':
        return;
      case 'wait': {
        const left = Date.parse(pendingDelete!) + undoWindowMs - clock().getTime();
        report.wakeInMs = Math.min(report.wakeInMs ?? left, left);
        return;
      }
      case 'link':
        return linkUp(id, row!, cloud!, link);
      case 'upload':
        return upload(id, row, saved!, cloud ?? undefined);
      case 'download':
        return download(id, row!, cloud!);
      case 'apply':
        return applyCloud(id, row!, saved!, cloud!, link);
      case 'conflict': {
        if (action.winner === 'remote') {
          keepCopy(id, saved!.trip);
          return applyCloud(id, row!, saved!, cloud!, link);
        }
        keepCopy(id, cloud!.trip);
        // Noted before uploading, so a failed upload does not make a second copy next time.
        record(id, { ...liveLink(row!, saved!, cloud!.print), localUpdatedAt: '' });
        return upload(id, row, saved!);
      }
      case 'delete-local':
        return removeLocal(id, row!, saved!, true);
      case 'conflict-delete':
        keepCopy(id, saved!.trip);
        return removeLocal(id, row!, saved!, false);
      case 'delete-remote': {
        if (readOnly) return;
        const { rowId } = row!;
        const localUpdatedAt = link?.localUpdatedAt ?? '';
        noteSent(id, { rowId, localUpdatedAt, archived: false, deletedAt: pendingDelete! });
        const version = await answerTo(remote.deleteTrip(rowId, row!.version, pendingDelete!));
        if (version === null) return notDone(id);
        state.updateAccount(userId, (next) => {
          // Restored while the request was on its way: the next pass brings it back.
          if (savedTrip(trips, id)) report.again = true;
          else delete next.deletes[id];
          delete next.sent[id];
          next.trips[id] = { rowId, version, localUpdatedAt, archived: false, state: 'deleted' };
          for (const other of Object.values(next.trips)) {
            if (other.refusal !== 'space') continue;
            // There is room now: as good as changed.
            other.localUpdatedAt = '';
            report.again = true;
          }
        });
        return;
      }
      case 'forget':
        state.updateAccount(userId, (next) => {
          delete next.deletes[id];
          delete next.sent[id];
          if (row && row.deletedAt !== null) {
            next.trips[id] = {
              rowId: row.rowId,
              version: row.version,
              localUpdatedAt: link?.localUpdatedAt ?? '',
              archived: link?.archived ?? false,
              state: 'deleted',
            };
          } else delete next.trips[id];
        });
        return;
      case 'mark': {
        if (readOnly) return;
        record(id, {
          rowId: row?.rowId ?? link?.rowId ?? '',
          version: row?.version ?? link?.version ?? '',
          localUpdatedAt: saved?.meta.updatedAt ?? link?.localUpdatedAt ?? '',
          archived: saved ? archivedOf(saved) : (link?.archived ?? false),
          state: action.state,
        });
        if (action.state === 'detached' && saved) {
          trips.getState().setTripMeta(id, { cloud: undefined });
        }
        return;
      }
    }
  }

  // Oldest first: each download goes to the front of the list, so the newest ends up there.
  const editedAt = (id: string) => {
    const doc = docs.get(rowFor.get(id)?.rowId ?? '');
    const stamp = isRecord(doc?.data) ? doc.data.updatedAt : undefined;
    return typeof stamp === 'string' ? stamp : (doc?.createdAt ?? '');
  };
  for (const id of [...ids].sort((a, b) => editedAt(a).localeCompare(editedAt(b)))) {
    checkStopped();
    try {
      await syncTrip(id);
    } catch (error) {
      // A problem with one trip must not stop the others.
      if (stopsSync(error)) throw error;
      report.failure =
        error instanceof RemoteError || error instanceof LocalStorageError
          ? error
          : new RemoteError('rejected', 'One trip could not be synced.');
    }
  }

  /* Short links made or switched off on another device ------------------------------------ */

  for (const [id, link] of readOnly ? [] : Object.entries(state.account(userId).trips)) {
    const row = rowFor.get(id);
    const cloud = savedTrip(trips, id)?.meta.cloud;
    if (link.state !== 'live' || !row || !cloud || cloud.id !== row.rowId) continue;
    const token = row.shareToken ?? undefined;
    // Not if this browser made or removed the link while the rows were being read.
    if (cloud.shareToken === token || cloud.shareToken !== linksBefore.get(id)) continue;
    trips.getState().setTripMeta(id, {
      cloud: {
        id: cloud.id,
        syncedAt: cloud.syncedAt,
        ...(token ? { shareToken: token } : {}),
      },
    });
  }

  state.updateAccount(userId, (account) => {
    account.away = {};
    account.unreadable = Object.fromEntries(unreadable);
    const refused = Object.values(account.trips).filter((l) => l.state === 'rejected');
    const [reason, ...others] = new Set(refused.map((l) => l.refusal));
    report.rejected = refused.length;
    report.refusal = others.length === 0 ? reason : undefined;
  });
  report.unreadable = unreadable.size;

  if (readOnly) {
    report.failure = new RemoteError('setup', READ_ONLY_MESSAGE);
    return report;
  }
  try {
    await syncProfile(deps, report, checkStopped);
  } catch (error) {
    if (!(error instanceof RemoteError) || error.kind === 'offline' || error.kind === 'auth') {
      throw error;
    }
    const message = { setup: NO_PROFILES_MESSAGE, rejected: PROFILE_REFUSED_MESSAGE, server: '' }[error.kind];
    report.failure = message ? new RemoteError(error.kind, message) : error;
  }

  if (!report.failure) {
    state.updateAccount(userId, (account) => {
      account.lastSyncedAt = clock().toISOString();
    });
  }
  return report;
}

/* ------------------------------------------------------------------ */
/* Traveler profile                                                    */
/* ------------------------------------------------------------------ */

/** Replaces the profile: every optional field is named, so that absent ones are cleared. */
function applyProfile(store: ProfileStore, next: TravelerProfile): void {
  const preferences = Object.fromEntries(
    Object.keys(TravelPreferencesSchema.shape).map((key) => [
      key,
      next.preferences[key as keyof TravelPreferences],
    ]),
  ) as TravelPreferences;
  store.getState().updateProfile({
    displayName: next.displayName,
    homeCity: next.homeCity,
    homeAirport: next.homeAirport,
    homeCurrency: next.homeCurrency,
    units: next.units,
    interests: next.interests,
    preferences,
    memories: next.memories,
    affinities: next.affinities,
    onboardingCompleted: next.onboardingCompleted,
    wipedAt: next.wipedAt,
  });
}

/** `fresh` also forgets what was waiting to be learned or decided on: it is from before. */
function replaceProfile(store: ProfileStore, next: TravelerProfile, fresh: boolean): TravelerProfile {
  if (fresh) store.getState().resetProfile();
  applyProfile(store, next);
  return store.getState().profile;
}

/** Reads what another tab stored. `false`: a newer version of the app owns it. */
function profileReadable(store: ProfileStore): boolean {
  store.getState().syncFromStorage();
  return store.getState().persistError?.kind !== 'newer_version';
}

/**
 * The profile in this browser is now this account's, whether or not the cloud can be reached. One that
 * another account left here is neither shown to this one nor sent with its requests; what its account
 * has not received yet is set aside until it is back.
 */
export function takeOverProfile({
  userId,
  profile,
  state,
}: Pick<SyncDeps, 'userId' | 'profile' | 'state'>): void {
  const before = state.read();
  const owner = before.profileOwner;
  if (owner === userId || !profileReadable(profile)) return;
  const left = profile.getState().profile;
  if (owner === undefined) {
    if (hasSubstance(left)) state.update((s) => void (s.profileOwner = userId));
    return;
  }
  const next = accountIn(before, userId).aside ?? createDefaultProfile();
  const undo = () =>
    state.update((s) => {
      s.accounts = before.accounts;
      s.profileOwner = owner;
    });
  const error = state.update((s) => {
    const theirs = accountIn(s, owner);
    delete theirs.aside;
    if (theirs.profileSent || profileUnsent(left, theirs.profile)) theirs.aside = left;
    // This browser holds no copy any more: the account's is taken as it is, not merged with nothing.
    else delete theirs.profile;
    const mine = accountIn(s, userId);
    if (!mine.aside && !mine.profile?.detached) {
      delete mine.profile;
      delete mine.profileSent;
    }
    delete mine.aside;
    s.profileOwner = userId;
  });
  if (error && error.kind !== 'unavailable') {
    undo();
    throw new LocalStorageError(error);
  }
  replaceProfile(profile, next, true);
  const unsaved = unsavedIn(profile);
  if (!unsaved) return;
  // A reload would bring the other profile back, and it would pass for this account's.
  profile.getState().rehydrate();
  undo();
  throw new LocalStorageError(unsaved);
}

async function syncProfile(deps: SyncDeps, report: SyncReport, checkStopped: () => void) {
  const { userId, remote, profile, state } = deps;
  const row = await remote.getProfile();
  checkStopped();
  if (!profileReadable(profile)) return;

  const { profile: stored, profileSent: sent } = state.account(userId);
  const local = profile.getState().profile;

  const remember = (version: string, agreed: TravelerProfile) =>
    state.updateAccount(userId, (account, s) => {
      account.profile = profileBase(agreed, version);
      delete account.profileSent;
      s.profileOwner = userId;
    });
  const send = async (next: TravelerProfile, version: string | null) => {
    const data = storable(next);
    state.updateAccount(userId, (account) => void (account.profileSent = profileBase(data, '')));
    const written =
      version === null ? await remote.insertProfile(data) : await remote.updateProfile(version, data);
    if (written === null) report.again = true;
    else remember(written, next);
  };

  if (!row) {
    // It was here and is gone: the cloud data was deleted. It is not sent again unasked.
    if (stored?.version) {
      state.updateAccount(userId, (account) => {
        account.profile = { ...stored, version: '', detached: true };
      });
    } else if (!stored?.detached) {
      // "Delete everything" since this device met the account is passed on, with nothing else to say.
      const wiped = stored !== undefined && local.wipedAt !== stored.wipedAt;
      if (hasSubstance(local) || wiped) await send(local, null);
      // Nothing on either side is an agreement too: a later "delete everything" here then also
      // reaches what another device has put in the account meanwhile.
      else {
        state.updateAccount(userId, (account) => {
          account.profile = profileBase(local, '');
        });
      }
    }
    return;
  }
  const cloud = readRemoteProfile(row.data);
  if (!cloud) {
    report.unreadable += 1;
    return;
  }
  // A detached copy starts over, as two that never met. What was sent and did arrive, if only without
  // an answer, is what both sides have held last.
  const base = stored?.detached ? undefined : sent && hasArrived(sent, stored, cloud) ? sent : stored;
  if (base && row.version === base.version && profileHash(local) === base.hash) return;

  // A browser with nothing to say takes the account's profile as it is.
  const merged = !base && !hasSubstance(local) ? cloud : mergeProfiles(base, local, cloud);
  const heardOfWipe =
    merged.wipedAt !== undefined && merged.wipedAt !== local.wipedAt && merged.wipedAt !== base?.wipedAt;
  const agreed =
    profileHash(merged) === profileHash(local) ? local : replaceProfile(profile, merged, heardOfWipe);
  if (profileHash(agreed) === profileHash(cloud)) return remember(row.version, agreed);
  // This copy now holds what the account held. Should the write lose a race, or never go out, the
  // next merge has to know that: what another device removes meanwhile would otherwise return.
  remember(row.version, cloud);
  return send(agreed, row.version);
}
