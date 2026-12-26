/**
 * What to do about one trip, given this device's copy, the cloud's and what was last synced.
 * Pure: the whole merge behaviour is this function.
 */

import { isAfter } from './content.ts';
import type { Likeness } from './content.ts';
import type { TripRow } from './remote.ts';
import type { SentTrip, TripLink } from './state.ts';

export interface DecisionInput {
  /** The saved trip in this browser. */
  local: { updatedAt: string; archived: boolean } | null;
  link: TripLink | null;
  remote: {
    version: string;
    deletedAt: string | null;
    archived: boolean;
    /** Known whenever the row changed since the last sync (or was never synced) and is not deleted. */
    likeness?: Likeness;
    editedAt?: string;
  } | null;
  /** When the trip was deleted in this browser, if that has not reached the cloud yet. */
  pendingDelete: string | null;
  now: number;
  /** A fresh deletion waits this long, so Undo does not travel to the cloud and back. */
  undoWindowMs: number;
}

export type Action =
  | { kind: 'none' }
  /** Both sides agree: remember that. */
  | { kind: 'link' }
  | { kind: 'upload' }
  /** New in this browser. */
  | { kind: 'download' }
  /** Replace the local copy with the cloud's. */
  | { kind: 'apply' }
  /** Both changed: the loser is kept as a copy. */
  | { kind: 'conflict'; winner: 'local' | 'remote' }
  | { kind: 'delete-local' }
  /** Deleted elsewhere while this browser had changes: keep them as a copy. */
  | { kind: 'conflict-delete' }
  | { kind: 'delete-remote' }
  | { kind: 'wait' }
  /** A pending or remembered deletion has nothing left to do. */
  | { kind: 'forget' }
  | { kind: 'mark'; state: 'deleted' | 'detached' };

/**
 * The link as it would be if every answer had arrived. A row whose plan is the one this browser last
 * agreed on, or sent without hearing back, holds nobody else's edit, whatever its version is.
 */
export function settledLink(
  link: TripLink | null,
  sent: readonly SentTrip[],
  row: Pick<TripRow, 'rowId' | 'version' | 'deletedAt'>,
  /** Of the plan in the row; not for a deleted row, or one that did not change. */
  print: string | undefined,
): TripLink | null {
  const mine = sent.filter((s) => s.rowId === row.rowId);
  const arrived = mine.findLast((s) =>
    row.deletedAt === null
      ? print !== undefined && s.print === print
      : s.deletedAt !== undefined && Date.parse(s.deletedAt) === Date.parse(row.deletedAt),
  );
  if (arrived) {
    const { deletedAt, ...agreed } = arrived;
    return { ...agreed, version: row.version, state: deletedAt ? 'deleted' : 'live' };
  }
  // Its id was made up here, so the first upload did arrive, and another device went on from it.
  const first = link ? undefined : mine[0];
  if (first) return { ...first, version: '', state: 'live' };
  if (print === undefined || link?.rowId !== row.rowId) return link;
  if (link.print === print) return { ...link, version: row.version };
  // A deletion sent from here may have emptied the row before another device filled it again.
  const emptied = link.version !== row.version && mine.some((s) => s.deletedAt !== undefined);
  return emptied ? { ...link, state: 'deleted' } : link;
}

export function isDirty(local: DecisionInput['local'], link: TripLink | null): boolean {
  if (!local || !link) return false;
  return local.updatedAt !== link.localUpdatedAt || local.archived !== link.archived;
}

export function decide(input: DecisionInput): Action {
  const { local, link, remote } = input;
  if (!local) return decideAbsent(input);
  const dirty = isDirty(local, link);
  /** Something here is not in the cloud. (What the server refused is not, edited since or not.) */
  const edited = link !== null && (local.updatedAt !== link.localUpdatedAt || link.state === 'rejected');

  if (!remote) {
    // "Delete cloud data" (here or elsewhere) means: do not upload again unless asked to.
    if (link?.state === 'detached') return { kind: 'none' };
    if (!link || link.state === 'deleted') return { kind: 'upload' };
    if (link.state === 'rejected') return dirty ? { kind: 'upload' } : { kind: 'none' };
    return { kind: 'mark', state: 'detached' };
  }

  if (remote.deletedAt !== null) {
    // Restored here after it was deleted (Undo, a backup): bring it back.
    if (link?.state === 'deleted') return { kind: 'upload' };
    const editedSince = isAfter(local.updatedAt, remote.deletedAt);
    if (link?.state === 'live' || link?.state === 'rejected') {
      if (!edited) return { kind: 'delete-local' };
      return editedSince ? { kind: 'upload' } : { kind: 'conflict-delete' };
    }
    if (editedSince) return { kind: 'upload' };
    return link?.state === 'detached' ? { kind: 'none' } : { kind: 'mark', state: 'detached' };
  }

  // The two sides of a plan. (Archiving is settled before, on its own.)
  const winner = isAfter(remote.editedAt ?? '', local.updatedAt) ? 'remote' : 'local';
  const newest: Action = winner === 'remote' ? { kind: 'apply' } : { kind: 'upload' };
  const bothChanged = (): Action => {
    if (remote.likeness === 'same') return { kind: 'link' };
    return remote.likeness === 'alike' ? newest : { kind: 'conflict', winner };
  };

  // Never compared, or not since a deletion emptied the row: it holds nothing of this browser's copy.
  if (!link || link.state === 'detached' || link.state === 'deleted') return bothChanged();
  if (remote.version === link.version) {
    if (dirty) return { kind: 'upload' };
    if (edited) return { kind: 'none' };
    // The same plan, with something looked up on another device.
    return (remote.likeness ?? 'same') === 'same' ? { kind: 'none' } : { kind: 'apply' };
  }
  if (edited) return bothChanged();
  return remote.likeness === 'same' && remote.archived === local.archived
    ? { kind: 'link' }
    : { kind: 'apply' };
}

function decideAbsent(input: DecisionInput): Action {
  const { link, remote, pendingDelete } = input;
  if (pendingDelete !== null) {
    if (!remote || remote.deletedAt !== null) return { kind: 'forget' };
    // Undo still has to find the place empty. A date ahead of now is from a clock set back since.
    const since = input.now - Date.parse(pendingDelete);
    if (since >= 0 && since < input.undoWindowMs) return { kind: 'wait' };
    const changedElsewhere = link
      ? link.version !== remote.version
      : isAfter(remote.editedAt ?? '', pendingDelete);
    // Someone changed it after this browser last saw it: keep their work.
    return changedElsewhere ? { kind: 'download' } : { kind: 'delete-remote' };
  }
  // Missing without having been deleted is never a reason to delete anything.
  if (!remote) return link ? { kind: 'forget' } : { kind: 'none' };
  if (remote.deletedAt !== null) {
    return link?.state === 'deleted' && link.version === remote.version
      ? { kind: 'none' }
      : { kind: 'mark', state: 'deleted' };
  }
  return { kind: 'download' };
}
