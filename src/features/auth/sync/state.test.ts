import { describe, expect, it } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { createMemoryStorage, persistError } from '../../../lib/stores/persistence.ts';
import type { PersistError } from '../../../lib/stores/persistence.ts';
import { SYNC_STORAGE_KEY, createSyncStateStore } from './state.ts';

describe('while what it describes cannot be saved', () => {
  function twoTabs() {
    const storage = createMemoryStorage();
    const trips = createStore(() => ({ persistError: null as PersistError | null }));
    const here = createSyncStateStore(storage, [trips]);
    const there = createSyncStateStore(storage);
    here.setActive('user-a');
    here.updateAccount('user-a', (account) => void (account.deletes.old = '2026-03-01T09:00:00.000Z'));
    return {
      storage,
      here,
      there,
      fail: (next: PersistError | null) => trips.setState({ persistError: next }),
    };
  }

  it('goes on in memory and is stored together with it', () => {
    const { storage, here, fail } = twoTabs();
    const stored = storage.getItem(SYNC_STORAGE_KEY);
    fail(persistError('quota'));
    expect(here.update((state) => void (state.owners.florence = 'user-a'))?.kind).toBe('quota');
    expect(here.read().owners).toEqual({ florence: 'user-a' });
    expect(storage.getItem(SYNC_STORAGE_KEY)).toBe(stored);

    fail(null);
    expect(createSyncStateStore(storage).read().owners).toEqual({ florence: 'user-a' });
  });

  it('follows the deletions another tab notes, sends and takes back', () => {
    const { here, there, fail } = twoTabs();
    fail(persistError('quota'));
    here.updateAccount('user-a', (account) => void (account.deletes.mine = '2026-03-01T09:01:00.000Z'));
    const deleted = (id: string, at: string | null) =>
      there.updateAccount('user-a', (account) => {
        if (at === null) delete account.deletes[id];
        else account.deletes[id] = at;
      });
    deleted('oslo', '2026-03-01T09:02:00.000Z');
    deleted('old', null);
    expect(Object.keys(here.account('user-a').deletes).sort()).toEqual(['mine', 'oslo']);
    deleted('oslo', null);
    expect(Object.keys(here.account('user-a').deletes)).toEqual(['mine']);

    fail(null);
    expect(Object.keys(there.account('user-a').deletes)).toEqual(['mine']);
  });
});
