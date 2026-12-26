/**
 * The traveler's trips: the one place a trip is changed.
 *
 * - Edits (`applyOps`, proposals) go through the engine reducer and each records one undo step.
 * - Background data (`applyBackground`: travel legs, verification) records none, and is added to
 *   the undo snapshots as well, so undoing an older edit does not lose it.
 * - Every change first re-reads storage if another tab wrote it, then writes synchronously, so
 *   nothing is pending when the tab closes. What is written passes `sanitizeForStorage`; memory
 *   keeps the full data.
 */

import { useMemo } from 'react';
import { create } from 'zustand';
import { computeBudget } from '../../../shared/engine/budget.ts';
import type { BudgetSummary } from '../../../shared/engine/budget.ts';
import { applyOps as reduceOps, describeOps, diffItineraries } from '../../../shared/engine/ops.ts';
import type { ApplyOpsResult, ItineraryDiff } from '../../../shared/engine/ops.ts';
import { ENGINE_WARNING_CODES, validateItinerary } from '../../../shared/engine/validate.ts';
import { newId } from '../../../shared/id.ts';
import { migrateItinerary, migrateSavedPlans } from '../../../shared/migrate.ts';
import type { ItineraryOp, ProposedChange } from '../../../shared/ops.ts';
import { ItinerarySchema } from '../../../shared/schemas.ts';
import type { ActivityWarning, Itinerary, TravelPreferences, WishlistItem } from '../../../shared/schemas.ts';
import { sanitizeForStorage } from '../../../shared/storage.ts';
import { effectivePreferences, isEqual, revalidate, sameContent } from '../trip/itinerary.ts';
import { planProposal, proposalBasis, withStableIds } from '../trip/proposals.ts';
import type { OpFailure, ProposalStatus, TripProposal } from '../trip/proposals.ts';
import { destinationNow, type LocalMoment } from '../trip/selectors.ts';
import { applyChoices, carryViewData, choiceKey } from '../trip/viewData.ts';
import {
  browserStorage,
  createMemoryStorage,
  parseJson,
  persistError,
  readItem,
  watchStorage,
  writeItem,
} from './persistence.ts';
import type { PersistError, StorageLike } from './persistence.ts';
import { getProfileForRequest, useProfileStore } from './profile.ts';
import {
  LEGACY_IMPORTED_KEY,
  LEGACY_TRIPS_KEY,
  TRIPS_STORAGE_KEY,
  defaultMeta,
  emptyHints,
  formatEnvelope,
  isSafeId,
  parseEnvelope,
  pruneTombstones,
  readRecord,
} from './tripsStorage.ts';
import type { Envelope, TripHints, TripMeta, TripOrigin, TripRecord, TripVersion } from './tripsStorage.ts';

export type { OpFailure, ProposalStatus, TripProposal } from '../trip/proposals.ts';
export type { TripHints, TripMeta, TripOrigin } from './tripsStorage.ts';
export { LEGACY_IMPORTED_KEY, LEGACY_TRIPS_KEY, TRIPS_STORAGE_KEY } from './tripsStorage.ts';

export const HISTORY_LIMIT = 50;
export const READ_ONLY_MESSAGE = 'This trip is read-only. Save a copy to your trips to change it.';
const PROPOSAL_LIMIT = 50;
const EPHEMERAL_LIMIT = 5;
const HINT_LIMIT = 200;

export interface HistoryEntry {
  label: string;
  itinerary: Itinerary;
  hints: TripHints;
  proposalId?: string;
  onHistory?: ApplyOptions['onHistory'];
  /** Background data was added after the snapshot was taken, so its warnings need recomputing. */
  stale?: boolean;
}

export interface TripHistory {
  past: HistoryEntry[];
  future: HistoryEntry[];
}

export interface ApplyOptions {
  /** `assistant` edits always respect locks. */
  source: 'user' | 'assistant';
  /** Undo label. Default: the first change, described. */
  label?: string;
  respectLocks?: boolean;
  /** `false`: every time stays as the operations have it, for a day worked out by the caller. */
  retime?: false;
  /** Called whenever this step has been undone or redone. */
  onHistory?: (direction: 'undo' | 'redo') => void;
}

export interface ProposalPreview {
  itinerary: Itinerary;
  diff: ItineraryDiff;
  errors: OpFailure[];
}

export interface TripListEntry {
  id: string;
  trip: Itinerary;
  meta: TripMeta;
}

export interface BackgroundContext {
  /** `false` when the function is being applied to an undo or redo snapshot. */
  current: boolean;
  hints: TripHints;
}

export type TripMetaPatch = Partial<Pick<TripMeta, 'origin' | 'cloud' | 'archived'>>;

export interface TripsState {
  trips: Record<string, Itinerary>;
  /** Saved trips, newest first. Ephemeral trips are not listed. */
  order: string[];
  meta: Record<string, TripMeta>;
  hydrated: boolean;
  persistError: PersistError | null;
  /** Stored entries that could not be read. They are kept in storage untouched. */
  skippedEntries: number;
  history: Record<string, TripHistory>;
  proposals: Record<string, TripProposal[]>;
  /** Trip-level warnings the server reported (generation, verification). Memory only. */
  serverWarnings: Record<string, ActivityWarning[]>;
  /** Internal: change counters and remembered choices per trip. */
  versions: Record<string, TripVersion>;
  /** Internal: days edited since travel legs were last computed for them. */
  editedDays: Record<string, number[]>;
  /** Internal: where ephemeral trips came from. */
  ephemeralSources: Record<string, { source: Itinerary; adoptedAs?: string }>;
  /** Internal: the saved trips last changed to match storage (another tab), not by a call in this one. */
  fromStorage: boolean;

  createTrip: (itinerary: Itinerary, options?: { origin?: TripOrigin }) => string;
  /** `editedAt`: when it was edited, if that was not now but on another device. */
  replaceTrip: (
    id: string,
    itinerary: Itinerary,
    options?: { history?: boolean; label?: string; editedAt?: string },
  ) => boolean;
  /**
   * Changes the saved places of a trip as one undo step (the itinerary operations do not cover the
   * wishlist). `false` for a missing or read-only trip.
   */
  setWishlist: (
    id: string,
    change: (wishlist: WishlistItem[]) => WishlistItem[],
    options?: Pick<ApplyOptions, 'label' | 'onHistory'>,
  ) => boolean;
  deleteTrip: (id: string) => { restore: () => void };
  duplicateTrip: (id: string) => string | null;
  importTrips: (
    list: readonly unknown[],
    options?: { origin?: TripOrigin },
  ) => { imported: string[]; skipped: number };
  setTripMeta: (id: string, patch: TripMetaPatch) => void;
  touchOpened: (id: string) => void;
  openEphemeralTrip: (itinerary: Itinerary, options?: { origin?: TripOrigin }) => string;
  adoptTrip: (id: string) => string | null;

  applyOps: (id: string, ops: ItineraryOp[], options: ApplyOptions) => ApplyOpsResult | null;
  undo: (id: string) => string | null;
  redo: (id: string) => string | null;
  canUndo: (id: string) => boolean;
  canRedo: (id: string) => boolean;
  lastUndoLabel: (id: string) => string | null;

  addProposal: (id: string, change: ProposedChange, options?: { messageId?: string }) => string | null;
  previewProposal: (id: string, proposalId: string) => ProposalPreview | null;
  acceptProposal: (
    id: string,
    proposalId: string,
    options?: Pick<ApplyOptions, 'onHistory'>,
  ) => ApplyOpsResult | null;
  rejectProposal: (id: string, proposalId: string) => void;
  proposalsFor: (id: string) => TripProposal[];

  applyBackground: (
    id: string,
    change: (itinerary: Itinerary, context: BackgroundContext) => Itinerary,
  ) => boolean;
  clearEditedDays: (id: string, dayNumbers: ReadonlyArray<number>) => void;
  setServerWarnings: (id: string, warnings: ActivityWarning[]) => void;

  syncFromStorage: () => void;
  /** Drops memory-only state (history, proposals, view data) and reads storage again. */
  rehydrate: () => void;
}

const own = <T>(map: Record<string, T>, id: string): T | undefined =>
  Object.hasOwn(map, id) ? map[id] : undefined;

function without<T>(map: Record<string, T>, id: string): Record<string, T> {
  if (!Object.hasOwn(map, id)) return map;
  const next = { ...map };
  delete next[id];
  return next;
}

const latest = (a: string | undefined, b: string | undefined) => ((a ?? '') > (b ?? '') ? a : b);

const preferencesFor = (itinerary: Itinerary): TravelPreferences =>
  effectivePreferences(itinerary, getProfileForRequest().preferences);

const EMPTY_PROPOSALS: TripProposal[] = [];

/** Empty state of everything a reload forgets. */
const memoryOnly = () => ({
  history: {} as Record<string, TripHistory>,
  proposals: {} as Record<string, TripProposal[]>,
  serverWarnings: {} as Record<string, ActivityWarning[]>,
  editedDays: {} as Record<string, number[]>,
  ephemeralSources: {} as Record<string, { source: Itinerary; adoptedAs?: string }>,
});

/** The undo label: what was applied. Operations the reducer refused are left out. */
function labelFor(before: Itinerary, ops: ItineraryOp[], errors: ApplyOpsResult['errors']): string {
  const refused = new Set(errors.map((e) => e.index));
  const applied = ops.filter((_, index) => !refused.has(index));
  const lines = describeOps(before, applied).filter((line) => !line.startsWith('Cannot apply:'));
  const [first] = lines;
  if (!first) return 'Edit trip';
  return lines.length > 1 ? `${first} (+${lines.length - 1} more)` : first;
}

const newest = <T>(record: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).slice(-HINT_LIMIT));

/** Remembers the times and travel modes the traveler chose, for later background rescheduling. */
function updateHints(
  hints: TripHints,
  before: Itinerary,
  ops: ItineraryOp[],
  errors: ApplyOpsResult['errors'],
): TripHints {
  const failed = new Set(errors.map((e) => e.index));
  const pinned = { ...hints.pinned };
  const modes = { ...hints.modes };
  ops.forEach((op, index) => {
    if (failed.has(index)) return;
    if (op.op === 'add_activity') {
      if (op.activityId && op.activity.time) pinned[op.activityId] = op.activity.time;
    } else if (op.op === 'update_activity') {
      if (op.patch.time) pinned[op.activityId] = op.patch.time;
      const chosen = op.patch.selectedTransportOptionId;
      for (const day of chosen ? before.days : []) {
        const i = day.activities.findIndex((a) => a.id === op.activityId);
        const next = day.activities[i + 1];
        const option = day.activities[i]?.leg?.options.find((o) => o.id === chosen);
        if (i >= 0 && next && option) modes[choiceKey(op.activityId, next.id)] = option.mode;
      }
    } else if (op.op === 'replace_activity') {
      if (op.activity.time) pinned[op.activityId] = op.activity.time;
      else delete pinned[op.activityId];
    } else if (op.op === 'move_activity' || op.op === 'remove_activity') {
      delete pinned[op.activityId];
    } else if (op.op === 'reorder_day') {
      const day = before.days.find((d) => d.dayNumber === op.dayNumber);
      op.activityIds.forEach((id, i) => {
        if (day?.activities[i]?.id !== id) delete pinned[id];
      });
    }
  });
  return { modes: newest(modes), pinned: newest(pinned) };
}

/** Without `errors` those of the last time it was applied stay: a redo brings the same result back. */
const withStatus = (
  all: Record<string, TripProposal[]>,
  tripId: string,
  proposalId: string,
  status: ProposalStatus,
  errors?: OpFailure[],
): Record<string, TripProposal[]> => ({
  ...all,
  [tripId]: (own(all, tripId) ?? []).map((p) =>
    p.id === proposalId ? { ...p, status, errors: errors ?? p.errors } : p,
  ),
});

/** Runs a proposal's operations without storing anything. Returns `trip` itself if nothing changes. */
function dryRun(trip: Itinerary, proposal: TripProposal) {
  const plan = planProposal(trip, proposal);
  const preferences = preferencesFor(trip);
  const result = reduceOps(trip, plan.ops, { respectLocks: true, preferences });
  const itinerary = sameContent(result.itinerary, trip) ? trip : revalidate(result.itinerary, preferences);
  const errors = [
    ...plan.stale,
    ...result.errors.map((e) => ({ index: plan.indices[e.index] ?? e.index, message: e.message })),
  ].sort((a, b) => a.index - b.index);
  return { itinerary, errors };
}

export interface TripsStoreDeps {
  storage?: StorageLike | null;
  now?: () => Date;
  /** Follow changes made by other tabs. */
  listen?: boolean;
}

export function createTripsStore(deps: TripsStoreDeps = {}) {
  const clock = deps.now ?? (() => new Date());
  const available = deps.storage === undefined ? browserStorage() : deps.storage;
  const storage = available ?? createMemoryStorage();

  // Bookkeeping about the stored copy; nothing renders from it.
  let tombstones: Record<string, number> = {};
  let unreadable: Record<string, unknown> = {};
  let lastRaw: string | null = null;
  /** A newer app version wrote what is stored: never overwrite it. */
  let newer = false;
  /** Unreadable stored data without a backup yet: do not overwrite it until there is one. */
  let unsaved: string | null = null;
  const persisted = new Map<string, string>();
  /** The stored form of each trip, for as long as nothing it was made from changes. */
  const serialized = new Map<
    string,
    { itinerary: Itinerary; meta: TripMeta; version: TripVersion; day: string; json: string }
  >();

  const nowIso = () => clock().toISOString();
  const nextRev = (previous = 0) => Math.max(previous + 1, clock().getTime());

  const store = create<TripsState>()((set, get) => {
    const report = (error: PersistError | null) => {
      if (get().persistError?.kind !== error?.kind) set({ persistError: error });
    };

    const taken = (id: string) =>
      !isSafeId(id) ||
      Object.hasOwn(get().trips, id) ||
      Object.hasOwn(tombstones, id) ||
      Object.hasOwn(unreadable, id);

    const freeId = (preferred: string, prefix = 'trip') => {
      let id = preferred;
      while (taken(id)) id = newId(prefix);
      return id;
    };

    /* Writing ------------------------------------------------------- */

    const serialize = (s: TripsState, id: string, now: string): string | null => {
      const itinerary = own(s.trips, id);
      const meta = own(s.meta, id);
      const version = own(s.versions, id);
      if (!itinerary || !meta || !version) return null;
      const day = now.slice(0, 10);
      const known = serialized.get(id);
      const hit =
        known?.itinerary === itinerary && known.meta === meta && known.version === version
          ? known
          : undefined;
      if (hit?.day === day) return hit.json;
      try {
        // On another day provider coordinates may have expired. If nothing has to go, the entry stays
        // as it is, with whatever a newer build of the app keeps in it that this one does not know.
        const clean = sanitizeForStorage(itinerary, { now });
        const storedMeta = { ...meta };
        delete storedMeta.ephemeral;
        const json =
          hit && isEqual(clean, itinerary)
            ? hit.json
            : JSON.stringify({
                itinerary: clean,
                meta: storedMeta,
                rev: version.rev,
                metaRev: version.metaRev,
                hints: version.hints,
              });
        serialized.set(id, { itinerary, meta, version, day, json });
        return json;
      } catch {
        return null;
      }
    };

    const backUp = (): PersistError | null => {
      if (unsaved === null) return null;
      const error = writeItem(storage, `${TRIPS_STORAGE_KEY}.corrupt`, unsaved);
      if (!error) unsaved = null;
      return error;
    };

    const write = () => {
      if (newer) return report(persistError('newer_version'));
      const blocked = backUp();
      if (blocked) return report(blocked);
      const s = get();
      const now = nowIso();
      const entries: Array<[string, string]> = [];
      let failed = false;
      for (const id of s.order) {
        const json = serialize(s, id, now);
        if (json === null) failed = true;
        // Never write an unsanitised trip; keep what was stored for it before.
        const entry = json ?? persisted.get(id);
        if (entry !== undefined) entries.push([id, entry]);
      }
      const order = entries.map(([id]) => id);
      for (const [id, entry] of Object.entries(unreadable)) {
        if (!order.includes(id)) entries.push([id, JSON.stringify(entry)]);
      }
      tombstones = pruneTombstones(tombstones, clock().getTime());
      const raw = formatEnvelope(entries, order, tombstones);
      if (raw !== lastRaw) {
        const error = writeItem(storage, TRIPS_STORAGE_KEY, raw);
        if (error) return report(error);
        lastRaw = raw;
        persisted.clear();
        for (const [id, json] of entries) persisted.set(id, json);
      }
      report(failed ? persistError('serialize') : available ? null : persistError('unavailable'));
    };

    /* Reading ------------------------------------------------------- */

    const merge = (s: TripsState, envelope: Extract<Envelope, { status: 'ok' }>): Partial<TripsState> => {
      const now = nowIso();
      for (const [id, at] of Object.entries(envelope.deleted)) {
        tombstones[id] = Math.max(own(tombstones, id) ?? 0, at);
      }
      const trips = { ...s.trips };
      const meta = { ...s.meta };
      const versions = { ...s.versions };
      const history = { ...s.history };
      const editedDays = { ...s.editedDays };
      const proposals = { ...s.proposals };
      const serverWarnings = { ...s.serverWarnings };
      const failed: Record<string, unknown> = {};
      let skipped = 0;

      for (const [id, entry] of envelope.entries) {
        const json = JSON.stringify(entry);
        if (persisted.get(id) === json && Object.hasOwn(trips, id)) continue;
        const record = readRecord(id, entry, now);
        if (!record) {
          if (!Object.hasOwn(unreadable, id)) skipped += 1;
          failed[id] = entry;
          continue;
        }
        persisted.set(id, json);
        const mine = own(versions, id);
        const current = own(trips, id);
        const currentMeta = own(meta, id);
        const { itinerary, meta: storedMeta, rev, metaRev, hints } = record;
        /** Until this tab changes the trip, the entry is written back as it was read. */
        const keepEntry = () => {
          if (record.intact && isEqual(meta[id], storedMeta)) {
            const inputs = { itinerary: trips[id]!, meta: meta[id]!, version: versions[id]! };
            serialized.set(id, { ...inputs, day: '', json });
          }
        };
        if (!mine || !current || !currentMeta) {
          trips[id] = itinerary;
          meta[id] = storedMeta;
          versions[id] = { rev, metaRev, hints };
          keepEntry();
          continue;
        }
        const lastOpenedAt = latest(currentMeta.lastOpenedAt, storedMeta.lastOpenedAt);
        let nextMeta: TripMeta = metaRev > mine.metaRev ? storedMeta : currentMeta;
        let nextVersion: TripVersion = { ...mine, metaRev: Math.max(metaRev, mine.metaRev) };
        if (rev >= mine.rev) {
          // Without an edit or a newer check elsewhere, memory is the richer copy of the same plan
          // (storage has provider content removed), so it only takes over what it lacks.
          const storedLeads = rev > mine.rev || (itinerary.verifiedAt ?? '') > (current.verifiedAt ?? '');
          const merged = storedLeads
            ? revalidate(
                applyChoices(carryViewData(itinerary, current), hints.modes),
                preferencesFor(itinerary),
              )
            : carryViewData(current, itinerary);
          if (!isEqual(merged, current)) trips[id] = merged;
          nextVersion = { ...nextVersion, rev, hints };
          nextMeta = { ...nextMeta, updatedAt: storedMeta.updatedAt };
          if (rev > mine.rev) {
            // Undoing now would silently revert what was changed elsewhere.
            delete history[id];
            delete editedDays[id];
          }
        } else {
          nextMeta = { ...nextMeta, updatedAt: currentMeta.updatedAt };
        }
        meta[id] = lastOpenedAt ? { ...nextMeta, lastOpenedAt } : nextMeta;
        versions[id] = nextVersion;
        if (rev >= mine.rev && metaRev >= mine.metaRev) keepEntry();
      }
      unreadable = failed;

      for (const [id, at] of Object.entries(tombstones)) {
        const version = own(versions, id);
        if (!version || version.rev > at || meta[id]?.ephemeral) continue;
        delete trips[id];
        delete meta[id];
        delete versions[id];
        delete history[id];
        delete editedDays[id];
        delete proposals[id];
        delete serverWarnings[id];
      }

      const stored = envelope.order.filter((id) => Object.hasOwn(trips, id));
      const listed = new Set(stored);
      // Trips this tab has but storage does not (a failed write) stay in front.
      const kept = s.order.filter((id) => Object.hasOwn(trips, id) && !listed.has(id));
      for (const id of kept) listed.add(id);
      const extra = Object.keys(trips).filter((id) => !listed.has(id) && !meta[id]?.ephemeral);
      return {
        trips,
        meta,
        versions,
        history,
        editedDays,
        proposals,
        serverWarnings,
        order: [...kept, ...stored, ...extra],
        skippedEntries: s.skippedEntries + skipped,
        fromStorage: true,
      };
    };

    const syncFromStorage = () => {
      const raw = readItem(storage, TRIPS_STORAGE_KEY);
      if (raw === undefined || raw === lastRaw) return;
      lastRaw = raw;
      if (raw === null) {
        persisted.clear();
        return;
      }
      const envelope = parseEnvelope(raw);
      if (envelope.status === 'corrupt') {
        // Keep a copy before anything overwrites it.
        unsaved = raw;
        backUp();
        set((s) => ({ skippedEntries: s.skippedEntries + 1 }));
        return;
      }
      // Data of a newer app version is shown as far as it can be read, and never overwritten.
      newer = envelope.newer;
      set(merge(get(), envelope));
      if (newer) report(persistError('newer_version'));
    };

    /** Provider coordinates expire: they must not lie in storage until someone edits something. */
    const dropExpired = () => {
      const now = nowIso();
      const trips = { ...get().trips };
      let expired = false;
      for (const [id, trip] of Object.entries(trips)) {
        const allowed = sanitizeForStorage(trip, { now });
        if (isEqual(allowed, trip)) {
          // Checked for today: the first change after loading need not do it again for every trip.
          const known = serialized.get(id);
          if (known?.itinerary === trip) known.day = now.slice(0, 10);
          continue;
        }
        trips[id] = allowed;
        expired = true;
      }
      if (!expired) return;
      set({ trips });
      write();
    };

    /** Applies a change to the latest stored state and saves it. `null` means nothing to change. */
    const commit = (change: (s: TripsState, now: string) => Partial<TripsState> | null): boolean => {
      syncFromStorage();
      const patch = change(get(), nowIso());
      if (!patch) return false;
      set({ ...patch, fromStorage: false });
      write();
      return true;
    };

    const insert = (
      s: TripsState,
      id: string,
      record: TripRecord,
      at: 'front' | 'back' = 'front',
    ): Partial<TripsState> => {
      const others = s.order.filter((other) => other !== id);
      return {
        trips: { ...s.trips, [id]: record.itinerary },
        meta: { ...s.meta, [id]: record.meta },
        versions: {
          ...s.versions,
          [id]: { rev: record.rev, metaRev: record.metaRev, hints: record.hints },
        },
        order: at === 'front' ? [id, ...others] : [...others, id],
      };
    };

    const remove = (s: TripsState, id: string): Partial<TripsState> => ({
      trips: without(s.trips, id),
      meta: without(s.meta, id),
      versions: without(s.versions, id),
      history: without(s.history, id),
      proposals: without(s.proposals, id),
      serverWarnings: without(s.serverWarnings, id),
      editedDays: without(s.editedDays, id),
      ephemeralSources: without(s.ephemeralSources, id),
      order: s.order.filter((other) => other !== id),
    });

    const freshRecord = (itinerary: Itinerary, origin: TripOrigin, now: string): TripRecord => ({
      itinerary,
      meta: {
        createdAt: itinerary.createdAt ?? now,
        // Coming from the traveler's own account is not an edit.
        updatedAt: (origin === 'cloud' && itinerary.updatedAt) || now,
        lastOpenedAt: now,
        origin,
      },
      rev: nextRev(),
      metaRev: nextRev(),
      hints: emptyHints(),
    });

    /* Edits --------------------------------------------------------- */

    const apply = (
      id: string,
      ops: ItineraryOp[],
      options: ApplyOptions,
      proposalId?: string,
    ): ApplyOpsResult | null => {
      let outcome = null as ApplyOpsResult | null;
      commit((s, now) => {
        const trip = own(s.trips, id);
        const meta = own(s.meta, id);
        const version = own(s.versions, id);
        if (!trip || !meta || !version) return null;
        if (meta.ephemeral) {
          const errors = ops.map((_, index) => ({ index, message: READ_ONLY_MESSAGE }));
          outcome = { itinerary: trip, changedDayNumbers: [], applied: 0, errors };
          return null;
        }
        const preferences = preferencesFor(trip);
        const { ops: prepared } = withStableIds({ id: '', summary: '', ops });
        const result = reduceOps(trip, prepared, {
          respectLocks: options.source === 'assistant' || options.respectLocks === true,
          preferences,
          retime: options.retime,
        });
        // Travel times that arrive later re-time an edited day, which this one asked not to be.
        const edited = options.retime === false ? [] : result.changedDayNumbers;
        if (sameContent(result.itinerary, trip)) {
          outcome = { ...result, itinerary: trip, changedDayNumbers: [] };
          return null;
        }
        const next = { ...revalidate(result.itinerary, preferences), updatedAt: now };
        outcome = { ...result, itinerary: next };
        const entry: HistoryEntry = {
          label: options.label ?? labelFor(trip, prepared, result.errors),
          itinerary: trip,
          hints: version.hints,
          ...(proposalId ? { proposalId } : {}),
          ...(options.onHistory ? { onHistory: options.onHistory } : {}),
        };
        return {
          trips: { ...s.trips, [id]: next },
          meta: { ...s.meta, [id]: { ...meta, updatedAt: now } },
          versions: {
            ...s.versions,
            [id]: {
              ...version,
              rev: nextRev(version.rev),
              hints: updateHints(version.hints, trip, prepared, result.errors),
            },
          },
          history: {
            ...s.history,
            [id]: { past: [...(own(s.history, id)?.past ?? []), entry].slice(-HISTORY_LIMIT), future: [] },
          },
          editedDays: {
            ...s.editedDays,
            [id]: [...new Set([...(own(s.editedDays, id) ?? []), ...edited])],
          },
          serverWarnings: {
            ...s.serverWarnings,
            // The browser recomputes its own codes; the server's copies are outdated now.
            [id]: (own(s.serverWarnings, id) ?? []).filter((w) => !ENGINE_WARNING_CODES.has(w.code)),
          },
        };
      });
      return outcome;
    };

    /** Undo (`from: 'past'`) or redo (`from: 'future'`). */
    const step = (id: string, from: 'past' | 'future'): string | null => {
      let done = null as HistoryEntry | null;
      commit((s, now) => {
        const history = own(s.history, id);
        const entry = history?.[from].at(-1);
        const trip = own(s.trips, id);
        const meta = own(s.meta, id);
        const version = own(s.versions, id);
        if (!history || !entry || !trip || !meta || !version) return null;
        const restored = entry.stale
          ? revalidate(entry.itinerary, preferencesFor(entry.itinerary))
          : entry.itinerary;
        const to = from === 'past' ? 'future' : 'past';
        const current: HistoryEntry = {
          label: entry.label,
          itinerary: trip,
          hints: version.hints,
          ...(entry.proposalId ? { proposalId: entry.proposalId } : {}),
          ...(entry.onHistory ? { onHistory: entry.onHistory } : {}),
        };
        done = entry;
        return {
          trips: { ...s.trips, [id]: { ...restored, updatedAt: now } },
          meta: { ...s.meta, [id]: { ...meta, updatedAt: now } },
          versions: {
            ...s.versions,
            [id]: { ...version, rev: nextRev(version.rev), hints: entry.hints },
          },
          history: {
            ...s.history,
            [id]: { ...history, [from]: history[from].slice(0, -1), [to]: [...history[to], current] },
          },
          editedDays: without(s.editedDays, id),
          proposals: entry.proposalId
            ? withStatus(s.proposals, id, entry.proposalId, from === 'past' ? 'pending' : 'applied')
            : s.proposals,
        };
      });
      done?.onHistory?.(from === 'past' ? 'undo' : 'redo');
      return done?.label ?? null;
    };

    const findProposal = (id: string, proposalId: string) =>
      own(get().proposals, id)?.find((p) => p.id === proposalId);

    /* Legacy -------------------------------------------------------- */

    const importLegacy = () => {
      if (readItem(storage, LEGACY_IMPORTED_KEY) !== null) return;
      const raw = readItem(storage, LEGACY_TRIPS_KEY);
      const list = raw ? parseJson(raw) : undefined;
      if (!Array.isArray(list)) return;
      const plans = migrateSavedPlans(list);
      commit((initial, now) => {
        let s = initial;
        for (const plan of plans) {
          if (Object.hasOwn(s.trips, plan.id) || Object.hasOwn(tombstones, plan.id) || !isSafeId(plan.id)) {
            continue;
          }
          // v1 ids were `Date.now()`, which preserves the order the trips were made in.
          const made = /^1[5-9]\d{11}$/.test(plan.id) ? new Date(Number(plan.id)).toISOString() : undefined;
          const createdAt = plan.createdAt ?? made;
          const meta = defaultMeta(createdAt ? { ...plan, createdAt } : plan, now);
          s = {
            ...s,
            ...insert(
              s,
              plan.id,
              { itinerary: plan, meta, rev: nextRev(), metaRev: nextRev(), hints: emptyHints() },
              'back',
            ),
          };
        }
        return { ...s, skippedEntries: s.skippedEntries + (list.length - plans.length) };
      });
      // The old key stays as a backup. The flag is only set once the trips are really saved.
      if (!get().persistError) writeItem(storage, LEGACY_IMPORTED_KEY, nowIso());
    };

    return {
      trips: {},
      order: [],
      meta: {},
      versions: {},
      ...memoryOnly(),
      hydrated: false,
      persistError: null,
      skippedEntries: 0,
      fromStorage: true,

      createTrip: (itinerary, { origin = 'local' } = {}) => {
        let id = '';
        commit((s, now) => {
          id = freeId(itinerary.id);
          const trip = { ...itinerary, id, createdAt: itinerary.createdAt ?? now, updatedAt: now };
          return insert(s, id, freshRecord(trip, origin, now));
        });
        return id;
      },

      replaceTrip: (id, itinerary, { history = true, label = 'Replace trip', editedAt } = {}) => {
        let found = false;
        commit((s, now) => {
          const current = own(s.trips, id);
          const meta = own(s.meta, id);
          const version = own(s.versions, id);
          if (!current || !meta || !version) return null;
          found = true;
          const createdAt = current.createdAt ?? itinerary.createdAt;
          const updatedAt = editedAt ?? now;
          const next: Itinerary = {
            ...itinerary,
            id,
            updatedAt,
            ...(createdAt ? { createdAt } : {}),
          };
          if (sameContent(current, next)) return null;
          const entry: HistoryEntry = { label, itinerary: current, hints: version.hints };
          return {
            trips: { ...s.trips, [id]: next },
            meta: { ...s.meta, [id]: { ...meta, updatedAt } },
            versions: { ...s.versions, [id]: { ...version, rev: nextRev(version.rev) } },
            // Without an undo step, older snapshots would revert the replacement, so they go.
            history:
              history && !meta.ephemeral
                ? {
                    ...s.history,
                    [id]: {
                      past: [...(own(s.history, id)?.past ?? []), entry].slice(-HISTORY_LIMIT),
                      future: [],
                    },
                  }
                : without(s.history, id),
            editedDays: without(s.editedDays, id),
            serverWarnings: without(s.serverWarnings, id),
          };
        });
        return found;
      },

      setWishlist: (id, change, { label = 'Change saved places', onHistory } = {}) => {
        let ok = false;
        commit((s, now) => {
          const trip = own(s.trips, id);
          const meta = own(s.meta, id);
          const version = own(s.versions, id);
          if (!trip || !meta || !version || meta.ephemeral) return null;
          ok = true;
          const wishlist = change(trip.wishlist);
          if (isEqual(wishlist, trip.wishlist)) return null;
          const entry: HistoryEntry = {
            label,
            itinerary: trip,
            hints: version.hints,
            ...(onHistory ? { onHistory } : {}),
          };
          return {
            trips: { ...s.trips, [id]: { ...trip, wishlist, updatedAt: now } },
            meta: { ...s.meta, [id]: { ...meta, updatedAt: now } },
            versions: { ...s.versions, [id]: { ...version, rev: nextRev(version.rev) } },
            history: {
              ...s.history,
              [id]: { past: [...(own(s.history, id)?.past ?? []), entry].slice(-HISTORY_LIMIT), future: [] },
            },
          };
        });
        return ok;
      },

      deleteTrip: (id) => {
        let removed = null as null | {
          record: TripRecord;
          position: number;
          history: TripHistory | undefined;
          proposals: TripProposal[] | undefined;
          warnings: ActivityWarning[] | undefined;
          source: { source: Itinerary; adoptedAs?: string } | undefined;
        };
        commit((s) => {
          const itinerary = own(s.trips, id);
          const meta = own(s.meta, id);
          const version = own(s.versions, id);
          if (!itinerary || !meta || !version) return null;
          removed = {
            record: { itinerary, meta, ...version },
            position: s.order.indexOf(id),
            history: own(s.history, id),
            proposals: own(s.proposals, id),
            warnings: own(s.serverWarnings, id),
            source: own(s.ephemeralSources, id),
          };
          if (!meta.ephemeral) tombstones[id] = nextRev(version.rev);
          serialized.delete(id);
          return remove(s, id);
        });
        return {
          restore: () => {
            const saved = removed;
            removed = null;
            if (!saved) return;
            commit((s, now) => {
              const back = own(s.trips, id);
              if (back) {
                // It came back by itself, changed on another device: neither version is dropped.
                const { itinerary, meta } = saved.record;
                if (sameContent(back, itinerary)) return null;
                const copy = freeId(newId('trip'));
                const title = `${itinerary.title || itinerary.destination} (copy)`;
                return insert(s, copy, freshRecord({ ...itinerary, id: copy, title }, meta.origin, now));
              }
              const rev = nextRev(Math.max(saved.record.rev, own(tombstones, id) ?? 0));
              delete tombstones[id];
              const ephemeral = saved.record.meta.ephemeral;
              const patch = insert(s, id, { ...saved.record, rev });
              const order = s.order.slice();
              if (!ephemeral) order.splice(Math.max(0, saved.position), 0, id);
              return {
                ...patch,
                order,
                ...(saved.history ? { history: { ...s.history, [id]: saved.history } } : {}),
                ...(saved.proposals ? { proposals: { ...s.proposals, [id]: saved.proposals } } : {}),
                ...(saved.warnings ? { serverWarnings: { ...s.serverWarnings, [id]: saved.warnings } } : {}),
                ...(saved.source ? { ephemeralSources: { ...s.ephemeralSources, [id]: saved.source } } : {}),
              };
            });
          },
        };
      },

      duplicateTrip: (id) => {
        let copy = null as string | null;
        commit((s, now) => {
          const trip = own(s.trips, id);
          const meta = own(s.meta, id);
          const version = own(s.versions, id);
          if (!trip || !meta || !version) return null;
          copy = freeId(newId('trip'));
          const itinerary = {
            ...trip,
            id: copy,
            title: `${trip.title || trip.destination} (copy)`,
            createdAt: now,
            updatedAt: now,
          };
          const record = freshRecord(itinerary, meta.origin === 'demo' ? 'demo' : 'local', now);
          return insert(s, copy, { ...record, hints: version.hints });
        });
        return copy;
      },

      importTrips: (list, { origin = 'local' } = {}) => {
        const added: Array<[string, TripRecord]> = [];
        let skipped = 0;
        commit((s, now) => {
          const existing = (id: string) =>
            own(s.trips, id) ?? added.find(([other]) => other === id)?.[1].itinerary;
          for (const raw of list) {
            const strict = ItinerarySchema.safeParse(raw);
            const trip = strict.success ? strict.data : migrateItinerary(raw);
            const known = trip ? existing(trip.id) : undefined;
            if (!trip || (known && sameContent(known, trip))) {
              skipped += 1;
              continue;
            }
            const id =
              known || !isSafeId(trip.id) || Object.hasOwn(unreadable, trip.id) ? newId('trip') : trip.id;
            // An explicit import brings a deleted trip back: its revision must beat the tombstone.
            const tombstone = own(tombstones, id) ?? 0;
            delete tombstones[id];
            const record = freshRecord({ ...trip, id }, origin, now);
            added.push([id, { ...record, rev: nextRev(tombstone) }]);
          }
          if (added.length === 0) return null;
          // Inserted in reverse, so the first of the list ends up in front.
          let next = s;
          for (const [id, record] of [...added].reverse()) next = { ...next, ...insert(next, id, record) };
          return next;
        });
        return { imported: added.map(([id]) => id), skipped };
      },

      setTripMeta: (id, patch) =>
        void commit((s) => {
          const meta = own(s.meta, id);
          const version = own(s.versions, id);
          if (!meta || !version) return null;
          const next: TripMeta = { ...meta, ...patch };
          if (isEqual(next, meta)) return null;
          return {
            meta: { ...s.meta, [id]: next },
            versions: { ...s.versions, [id]: { ...version, metaRev: nextRev(version.metaRev) } },
          };
        }),

      touchOpened: (id) =>
        void commit((s, now) => {
          const meta = own(s.meta, id);
          return meta ? { meta: { ...s.meta, [id]: { ...meta, lastOpenedAt: now } } } : null;
        }),

      openEphemeralTrip: (itinerary, { origin = 'shared' } = {}) => {
        const s = get();
        const existing = Object.keys(s.ephemeralSources).find(
          (id) => s.ephemeralSources[id]?.source.id === itinerary.id && Object.hasOwn(s.trips, id),
        );
        // Opening the same link again must not duplicate it, nor discard data fetched since.
        if (existing && isEqual(s.ephemeralSources[existing]?.source, itinerary)) return existing;

        const id = existing ?? freeId(newId('shared'), 'shared');
        const now = nowIso();
        const stale = Object.keys(s.ephemeralSources)
          .filter((other) => other !== id)
          .slice(0, -(EPHEMERAL_LIMIT - 1));
        let next: TripsState = s;
        for (const other of stale) next = { ...next, ...remove(next, other) };
        set({
          ...next,
          trips: { ...next.trips, [id]: { ...itinerary, id } },
          meta: {
            ...next.meta,
            [id]: {
              createdAt: itinerary.createdAt ?? now,
              updatedAt: itinerary.updatedAt ?? now,
              lastOpenedAt: now,
              origin,
              ephemeral: true,
            },
          },
          versions: { ...next.versions, [id]: { rev: 0, metaRev: 0, hints: emptyHints() } },
          ephemeralSources: { ...next.ephemeralSources, [id]: { source: itinerary } },
        });
        return id;
      },

      adoptTrip: (id) => {
        let adopted = null as string | null;
        commit((s, now) => {
          const trip = own(s.trips, id);
          const meta = own(s.meta, id);
          const version = own(s.versions, id);
          const origin = own(s.ephemeralSources, id);
          if (!trip || !meta?.ephemeral || !version || !origin) return null;
          if (origin.adoptedAs && Object.hasOwn(s.trips, origin.adoptedAs)) {
            adopted = origin.adoptedAs;
            return null;
          }
          adopted = freeId(newId('trip'));
          const itinerary = { ...trip, id: adopted, createdAt: now, updatedAt: now };
          const record = freshRecord(itinerary, 'local', now);
          const warnings = own(s.serverWarnings, id);
          return {
            ...insert(s, adopted, { ...record, hints: version.hints }),
            ephemeralSources: { ...s.ephemeralSources, [id]: { ...origin, adoptedAs: adopted } },
            ...(warnings ? { serverWarnings: { ...s.serverWarnings, [adopted]: warnings } } : {}),
          };
        });
        return adopted;
      },

      applyOps: (id, ops, options) => apply(id, ops, options),
      undo: (id) => step(id, 'past'),
      redo: (id) => step(id, 'future'),
      canUndo: (id) => (own(get().history, id)?.past.length ?? 0) > 0,
      canRedo: (id) => (own(get().history, id)?.future.length ?? 0) > 0,
      lastUndoLabel: (id) => own(get().history, id)?.past.at(-1)?.label ?? null,

      addProposal: (id, change, { messageId } = {}) => {
        syncFromStorage();
        const trip = own(get().trips, id);
        if (!trip) return null;
        const list = own(get().proposals, id) ?? [];
        // A replayed stream must not offer the same change twice.
        const repeat = list.find((p) => p.change.id === change.id && p.messageId === messageId);
        if (repeat) return repeat.id;
        let proposalId = change.id || newId('proposal');
        while (list.some((p) => p.id === proposalId)) proposalId = newId('proposal');
        const stable = withStableIds(change);
        const proposal: TripProposal = {
          id: proposalId,
          tripId: id,
          change: stable,
          status: 'pending',
          createdAt: nowIso(),
          errors: [],
          basis: proposalBasis(trip, stable.ops),
          ...(messageId === undefined ? {} : { messageId }),
        };
        const all = [...list, proposal];
        const excess = all.length - PROPOSAL_LIMIT;
        const settled = new Set(
          all
            .filter((p) => p.status !== 'pending')
            .slice(0, Math.max(0, excess))
            .map((p) => p.id),
        );
        const kept = all.filter((p) => !settled.has(p.id)).slice(-PROPOSAL_LIMIT);
        set((s) => ({ proposals: { ...s.proposals, [id]: kept } }));
        return proposalId;
      },

      previewProposal: (id, proposalId) => {
        const trip = own(get().trips, id);
        const proposal = findProposal(id, proposalId);
        if (!trip || !proposal) return null;
        const { itinerary, errors } = dryRun(trip, proposal);
        return { itinerary, errors, diff: diffItineraries(trip, itinerary) };
      },

      acceptProposal: (id, proposalId, { onHistory } = {}) => {
        syncFromStorage();
        const trip = own(get().trips, id);
        const proposal = findProposal(id, proposalId);
        if (!trip || !proposal || proposal.status !== 'pending') return null;
        const plan = planProposal(trip, proposal);
        // The summary names everything proposed, so it only labels the step if all of it can apply.
        const complete = plan.stale.length === 0 && dryRun(trip, proposal).errors.length === 0;
        const options: ApplyOptions = {
          source: 'assistant',
          ...(complete ? { label: proposal.change.summary } : {}),
          ...(onHistory ? { onHistory } : {}),
        };
        const result: ApplyOpsResult =
          plan.ops.length > 0
            ? (apply(id, plan.ops, options, proposalId) ?? {
                itinerary: trip,
                changedDayNumbers: [],
                applied: 0,
                errors: [],
              })
            : { itinerary: trip, changedDayNumbers: [], applied: 0, errors: [] };
        const errors = [
          ...plan.stale,
          ...result.errors.map((e) => ({ index: plan.indices[e.index] ?? e.index, message: e.message })),
        ].sort((a, b) => a.index - b.index);
        set((s) => ({
          proposals: withStatus(
            s.proposals,
            id,
            proposalId,
            result.applied > 0 ? 'applied' : 'failed',
            errors,
          ),
        }));
        return { ...result, errors };
      },

      rejectProposal: (id, proposalId) => {
        if (findProposal(id, proposalId)?.status !== 'pending') return;
        set((s) => ({ proposals: withStatus(s.proposals, id, proposalId, 'rejected') }));
      },

      proposalsFor: (id) => own(get().proposals, id) ?? EMPTY_PROPOSALS,

      applyBackground: (id, change) => {
        syncFromStorage();
        const s = get();
        const trip = own(s.trips, id);
        const version = own(s.versions, id);
        if (!trip || !version) return false;
        const next = change(trip, { current: true, hints: version.hints });
        const history = own(s.history, id);
        let touched = false;
        const update = (entry: HistoryEntry): HistoryEntry => {
          const itinerary = change(entry.itinerary, { current: false, hints: entry.hints });
          if (itinerary === entry.itinerary) return entry;
          touched = true;
          return { ...entry, itinerary, stale: true };
        };
        const nextHistory = history && {
          past: history.past.map(update),
          future: history.future.map(update),
        };
        if (next === trip && !touched) return false;
        set({
          trips: { ...s.trips, [id]: next },
          ...(nextHistory && touched ? { history: { ...s.history, [id]: nextHistory } } : {}),
        });
        // No new `rev`: this is not an edit, and must not discard another tab's undo history.
        write();
        return next !== trip;
      },

      clearEditedDays: (id, dayNumbers) =>
        set((s) => {
          const days = own(s.editedDays, id);
          if (!days) return s;
          const left = days.filter((d) => !dayNumbers.includes(d));
          return {
            editedDays: left.length ? { ...s.editedDays, [id]: left } : without(s.editedDays, id),
          };
        }),

      setServerWarnings: (id, warnings) =>
        set((s) => ({ serverWarnings: { ...s.serverWarnings, [id]: warnings } })),

      syncFromStorage: () => {
        syncFromStorage();
        // What could not be saved before may fit by now.
        if (get().persistError && !newer) write();
      },

      rehydrate: () => {
        tombstones = {};
        unreadable = {};
        lastRaw = null;
        newer = false;
        unsaved = null;
        persisted.clear();
        serialized.clear();
        set({
          trips: {},
          order: [],
          meta: {},
          versions: {},
          ...memoryOnly(),
          persistError: available ? null : persistError('unavailable'),
          skippedEntries: 0,
          fromStorage: true,
        });
        syncFromStorage();
        importLegacy();
        dropExpired();
        set({ hydrated: true });
      },
    };
  });

  store.getState().rehydrate();
  if (deps.listen ?? true) watchStorage([TRIPS_STORAGE_KEY], () => store.getState().syncFromStorage());
  return store;
}

export const useTripsStore = createTripsStore();

/* ------------------------------------------------------------------ */
/* Hooks and selectors                                                 */
/* ------------------------------------------------------------------ */

export function useTrip(id: string | null | undefined): Itinerary | undefined {
  return useTripsStore((s) => (id ? own(s.trips, id) : undefined));
}

export function useTripMeta(id: string | null | undefined): TripMeta | undefined {
  return useTripsStore((s) => (id ? own(s.meta, id) : undefined));
}

/** Saved trips, most recently opened first. */
export function listTrips(s: Pick<TripsState, 'trips' | 'meta' | 'order'>): TripListEntry[] {
  const openedAt = (e: TripListEntry) => e.meta.lastOpenedAt ?? e.meta.createdAt;
  return s.order
    .flatMap((id) => {
      const trip = own(s.trips, id);
      const meta = own(s.meta, id);
      return trip && meta && !meta.ephemeral ? [{ id, trip, meta }] : [];
    })
    .sort((a, b) => openedAt(b).localeCompare(openedAt(a)));
}

export function useTripList(): TripListEntry[] {
  const trips = useTripsStore((s) => s.trips);
  const meta = useTripsStore((s) => s.meta);
  const order = useTripsStore((s) => s.order);
  return useMemo(() => listTrips({ trips, meta, order }), [trips, meta, order]);
}

export function useTripBudget(id: string | null | undefined): BudgetSummary | undefined {
  const trip = useTrip(id);
  return useMemo(() => (trip ? computeBudget(trip) : undefined), [trip]);
}

export interface TripWarnings {
  /** Warnings about the trip as a whole. */
  trip: ActivityWarning[];
  byActivity: Record<string, ActivityWarning[]>;
  /** 0..100, 100 = no problems found. */
  score: number;
  count: number;
}

const NO_WARNINGS: TripWarnings = { trip: [], byActivity: {}, score: 100, count: 0 };

/**
 * Worked out here from the trip as it is now. The server's copy is from when it answered: with new
 * fares since, the plan would be over its budget twice, by two amounts.
 */
const WORKED_OUT_HERE: ReadonlySet<string> = new Set(['over_budget', 'outside_day_window']);

/** With `now`, days that are over are left out: nothing about them can be put right any more. */
export function tripWarningsOf(
  trip: Itinerary | undefined,
  server: ActivityWarning[] = [],
  profile?: TravelPreferences,
  now?: LocalMoment,
): TripWarnings {
  if (!trip) return NO_WARNINGS;
  const preferences = effectivePreferences(trip, profile);
  const result = validateItinerary(trip, { preferences, ...(now ? { now } : {}) });
  const seen = new Set<string>();
  const told = server.filter((w) => !WORKED_OUT_HERE.has(w.code));
  const overall = [...result.trip, ...told].filter((w) => {
    const key = `${w.code}|${w.message}`;
    return seen.has(key) ? false : Boolean(seen.add(key));
  });
  const byActivity: Record<string, ActivityWarning[]> = {};
  let count = overall.length;
  for (const activity of trip.days.flatMap((d) => (now && d.date < now.date ? [] : d.activities))) {
    if (!activity.warnings?.length) continue;
    byActivity[activity.id] = activity.warnings;
    count += activity.warnings.length;
  }
  return { trip: overall, byActivity, score: result.score, count };
}

export function useTripWarnings(id: string | null | undefined): TripWarnings {
  const trip = useTrip(id);
  const server = useTripsStore((s) => (id ? own(s.serverWarnings, id) : undefined));
  const preferences = useProfileStore((s) => s.profile.preferences);
  const today = trip && destinationNow(trip).date;
  return useMemo(
    () => tripWarningsOf(trip, server, preferences, today ? { date: today, time: '00:00' } : undefined),
    [trip, server, preferences, today],
  );
}

export interface TripHistoryStatus {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
}

export function useTripHistory(id: string | null | undefined): TripHistoryStatus {
  const history = useTripsStore((s) => (id ? own(s.history, id) : undefined));
  return useMemo(() => {
    const undoLabel = history?.past.at(-1)?.label ?? null;
    const redoLabel = history?.future.at(-1)?.label ?? null;
    return { canUndo: undoLabel !== null, canRedo: redoLabel !== null, undoLabel, redoLabel };
  }, [history]);
}

export function useProposals(id: string | null | undefined): TripProposal[] {
  return useTripsStore((s) => (id ? (own(s.proposals, id) ?? EMPTY_PROPOSALS) : EMPTY_PROPOSALS));
}
