/**
 * Notes which saved trips are deleted (or come back) in this browser, so that sync can tell a
 * deletion from a trip it has not seen yet. It runs from app start, before anything about the cloud
 * is loaded, so deleting while offline counts too.
 */

import { emptyAccount } from './state.ts';
import type { SyncStateStore } from './state.ts';
import type { TripsStore } from './engine.ts';

function savedIds(trips: TripsStore): Set<string> {
  const { order, meta } = trips.getState();
  return new Set(order.filter((id) => meta[id] && !meta[id].ephemeral));
}

export function watchDeletions(
  trips: TripsStore,
  state: SyncStateStore,
  now: () => Date = () => new Date(),
): () => void {
  let known = savedIds(trips);
  return trips.subscribe(() => {
    const current = savedIds(trips);
    const removed = [...known].filter((id) => !current.has(id));
    const added = [...current].filter((id) => !known.has(id));
    known = current;
    if (removed.length === 0 && added.length === 0) return;
    state.update((s) => {
      // Signed out: deletions are not sent anywhere.
      const user = s.active;
      if (user === null) return;
      const account = s.accounts[user] ?? emptyAccount();
      s.accounts[user] = account;
      const at = now().toISOString();
      for (const id of removed) {
        if ((s.owners[id] ?? user) === user) account.deletes[id] = at;
      }
      for (const id of added) {
        delete account.deletes[id];
        s.owners[id] ??= user;
      }
    });
  });
}
