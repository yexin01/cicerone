/**
 * What to do about one trip, given this device's copy, the cloud's and what was last synced.
 * Pure: the whole merge behaviour is this function.
 */

import { isAfter } from './content.ts';
import type { Likeness } from './content.ts';
import type { TripLink } from './state.ts';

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

export function isDirty(local: DecisionInput['local'], link: TripLink | null): boolean {
  if (!local || !link) return false;
  return local.updatedAt !== link.localUpdatedAt || local.archived !== link.archived;
}

export function decide(input: DecisionInput): Action {
  const { local, link, remote } = input;
  if (!local) return decideAbsent(input);
  const dirty = isDirty(local, link);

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
    if (link?.state === 'live') {
      if (!dirty) return { kind: 'delete-local' };
      return editedSince ? { kind: 'upload' } : { kind: 'conflict-delete' };
    }
    if (editedSince) return { kind: 'upload' };
    return link?.state === 'detached' ? { kind: 'none' } : { kind: 'mark', state: 'detached' };
  }

  const winner = isAfter(remote.editedAt ?? '', local.updatedAt) ? 'remote' : 'local';
  const newest: Action = winner === 'remote' ? { kind: 'apply' } : { kind: 'upload' };
  const bothChanged = (): Action => {
    if (remote.likeness === 'same') return { kind: 'link' };
    return remote.likeness === 'alike' ? newest : { kind: 'conflict', winner };
  };

  if (!link || link.state === 'detached') return bothChanged();
  const changed = remote.version !== link.version;
  // Deleted before, and alive again in both places.
  if (link.state === 'deleted') return bothChanged();
  if (!changed) return dirty ? { kind: 'upload' } : { kind: 'none' };
  if (dirty) return bothChanged();
  return remote.likeness === 'same' && remote.archived === local.archived
    ? { kind: 'link' }
    : { kind: 'apply' };
}

function decideAbsent(input: DecisionInput): Action {
  const { link, remote, pendingDelete } = input;
  if (pendingDelete !== null) {
    if (!remote || remote.deletedAt !== null) return { kind: 'forget' };
    const changedElsewhere = link
      ? link.version !== remote.version
      : isAfter(remote.editedAt ?? '', pendingDelete);
    // Someone changed it after this browser last saw it: keep their work.
    if (changedElsewhere) return { kind: 'download' };
    if (input.now - Date.parse(pendingDelete) < input.undoWindowMs) return { kind: 'wait' };
    return { kind: 'delete-remote' };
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
