/**
 * Notes which saved trips are deleted (or come back) in this tab, so that sync can tell a deletion
 * from a trip it has not seen yet. It runs from app start, before anything about the cloud is
 * loaded, so deleting while offline counts too. What other tabs do, they note themselves.
 */

import { accountIn } from './state.ts';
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
  return trips.subscribe((next) => {
    const current = savedIds(trips);
    const removed = [...known].filter((id) => !current.has(id));
    const added = [...current].filter((id) => !known.has(id));
    known = current;
    if (next.fromStorage || (removed.length === 0 && added.length === 0)) return;
    state.update((s) => {
      const user = s.active;
      const at = now().toISOString();
      for (const id of removed) {
        const owner = s.owners[id] ?? user;
        if (owner === null) continue;
        // Only the account that is signed in deletes in the cloud. Another one, or the owner after
        // signing out, may just be clearing this browser: the owner is asked on coming back.
        const account = accountIn(s, owner);
        (owner === user ? account.deletes : account.away)[id] = at;
      }
      for (const id of added) {
        const owner = s.owners[id] ?? user;
        if (owner === null) continue;
        s.owners[id] = owner;
        const account = accountIn(s, owner);
        delete account.deletes[id];
        delete account.away[id];
      }
    });
  });
}
