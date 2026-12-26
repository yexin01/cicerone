/**
 * When to sync: after changes (debounced), now and then while visible, on coming back to the tab or
 * online, and again with growing pauses after a failure. One pass at a time, across tabs.
 */

import {
  LocalStorageError,
  adoptLocalTrips,
  detachAll,
  localOnlyTrips,
  pendingChanges,
  profileStaysLocal,
  someoneElse,
  syncOnce,
  takeOverProfile,
} from './engine.ts';
import type { SyncDeps, SyncReport } from './engine.ts';
import { hasSubstance } from './profileMerge.ts';
import { RemoteError } from './remote.ts';
import type { RemoteErrorKind, RemoteStore } from './remote.ts';
import type { CloudStatus } from './status.ts';

export interface ControllerOptions extends Pick<SyncDeps, 'userId' | 'trips' | 'profile' | 'state'> {
  remote: (signal: AbortSignal) => RemoteStore;
  onStatus: (status: Partial<CloudStatus>) => void;
  onReport: (report: SyncReport) => void;
  timing?: Partial<typeof TIMING>;
}

export const TIMING = {
  /** Quiet time after a change before it is sent, and the longest a change may wait. */
  debounce: 2500,
  maxWait: 10_000,
  /** Looking for changes made elsewhere while the tab is visible. */
  period: 3 * 60_000,
  /** Coming back to the tab looks again if the last pass is older than this. */
  stale: 30_000,
  retryFirst: 2000,
  retryMax: 5 * 60_000,
  undoWindow: 10_000,
};

const MAX_PASSES = 4;
const LOCK = 'cicerone-sync';

export interface SyncController {
  /** Syncs now. Resolves `true` when the pass succeeded. */
  sync: () => Promise<boolean>;
  /** Tries to send what is waiting, for at most `ms`. Returns how many changes are left. */
  flush: (ms: number) => Promise<number>;
  addLocalTrips: () => Promise<boolean>;
  /** Removes this account's data from the cloud; the trips stay in this browser. */
  deleteCloudData: () => Promise<void>;
  stop: () => void;
}

async function withLock<T>(signal: AbortSignal, task: () => T | Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  return locks ? locks.request(LOCK, { signal }, task) : task();
}

export function startSyncController(options: ControllerOptions): SyncController {
  const { userId, trips, profile, state, onStatus, onReport } = options;
  const timing = { ...TIMING, ...options.timing };
  const lifetime = new AbortController();
  const remote = options.remote(lifetime.signal);
  const deps = { userId, trips, profile, state };

  let timer: ReturnType<typeof setTimeout> | undefined;
  let timerDue = Infinity;
  let debounceStarted: number | undefined;
  let running: Promise<boolean> | null = null;
  let requested = false;
  let failures = 0;
  let lastRun = 0;
  let undoWindow = timing.undoWindow;
  /** What was refused or unreadable is tried again when the app starts and when the traveler asks. */
  let retryFailed = true;

  const online = () => typeof navigator === 'undefined' || navigator.onLine;
  const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';

  const counts = () => ({
    pending: pendingChanges(deps),
    localOnly: localOnlyTrips(deps).length,
    profileLocal: profileStaysLocal(deps),
  });

  /** Runs after `delay`, or earlier if something already asked for that. */
  const schedule = (delay: number) => {
    const due = Date.now() + delay;
    if (lifetime.signal.aborted || due >= timerDue) return;
    clearTimeout(timer);
    timerDue = due;
    timer = setTimeout(() => void run(), delay);
  };

  const retry = (kind?: RemoteErrorKind | null) => {
    // Missing tables or an expired sign-in do not fix themselves in seconds.
    if (kind === 'setup' || kind === 'auth') return schedule(timing.retryMax);
    failures += 1;
    schedule(Math.min(timing.retryFirst * 2 ** (failures - 1), timing.retryMax));
  };

  async function pass(): Promise<boolean> {
    let last: SyncReport | undefined;
    await withLock(lifetime.signal, async () => {
      for (let i = 0; i < MAX_PASSES; i++) {
        const failedToo = retryFailed;
        retryFailed = false;
        const report = await syncOnce({
          ...deps,
          remote,
          signal: lifetime.signal,
          undoWindowMs: undoWindow,
          retryFailed: failedToo,
        }).catch((error: unknown) => {
          retryFailed ||= failedToo;
          throw error;
        });
        onReport(report);
        last = report;
        if (!report.again) return;
      }
    });
    const report = last;
    if (lifetime.signal.aborted || !report) return false;
    const { failure: problem, wakeInMs, unreadable, rejected, refusal } = report;
    if (wakeInMs !== null) schedule(wakeInMs + 100);
    onStatus({
      state: problem ? 'error' : 'synced',
      error: problem?.message ?? null,
      lastSyncedAt: state.account(userId).lastSyncedAt ?? null,
      unreadable,
      rejected,
      refusal,
      ...counts(),
    });
    // Still unsettled after several passes: back off, so that nothing can make this spin.
    if (problem || report.again) retry(problem instanceof RemoteError ? problem.kind : null);
    else failures = 0;
    return !problem;
  }

  function fail(error: unknown): false {
    if (lifetime.signal.aborted) return false;
    const kind = error instanceof RemoteError ? error.kind : null;
    if (kind === 'offline') {
      onStatus({ state: 'offline', error: null, ...counts() });
    } else {
      const message =
        error instanceof RemoteError || error instanceof LocalStorageError
          ? error.message
          : 'Could not sync your trips.';
      onStatus({ state: 'error', error: message, ...counts() });
    }
    retry(kind);
    return false;
  }

  function run(): Promise<boolean> {
    clearTimeout(timer);
    timerDue = Infinity;
    debounceStarted = undefined;
    if (lifetime.signal.aborted) return Promise.resolve(false);
    if (running) {
      requested = true;
      return running;
    }
    if (!online()) {
      onStatus({ state: 'offline', error: null, ...counts() });
      return Promise.resolve(false);
    }
    lastRun = Date.now();
    onStatus({ state: 'syncing', error: null });
    running = pass()
      .catch(fail)
      .finally(() => {
        running = null;
        if (requested) {
          requested = false;
          schedule(0);
        }
      });
    return running;
  }

  /** A change in this browser: wait for quiet, but not for ever. */
  const changed = () => {
    if (lifetime.signal.aborted) return;
    const now = counts();
    const waiting = now.pending;
    onStatus(now);
    if (waiting === 0) return;
    debounceStarted ??= Date.now();
    const left = debounceStarted + timing.maxWait - Date.now();
    clearTimeout(timer);
    timerDue = Infinity;
    schedule(Math.max(0, Math.min(timing.debounce, left)));
  };

  const lookAgain = () => {
    if (visible() && Date.now() - lastRun > timing.stale) void run();
  };
  const onVisibility = () => {
    if (visible()) lookAgain();
    else if (pendingChanges(deps) > 0) void run();
  };
  const onOnline = () => {
    failures = 0;
    void run();
  };
  const onOffline = () => onStatus({ state: 'offline', error: null });

  const unsubscribe = [
    trips.subscribe((next, before) => {
      if (next.trips !== before.trips || next.meta !== before.meta) changed();
    }),
    profile.subscribe((next, before) => {
      if (next.profile === before.profile) return;
      // What is written while signed in is this account's, also if it never gets out: it must
      // not pass to whoever signs in here next.
      if (hasSubstance(next.profile)) {
        state.update((s) => {
          if (s.active === userId) s.profileOwner ??= userId;
        });
      }
      changed();
    }),
  ];
  const interval = setInterval(() => {
    if (visible()) void run();
  }, timing.period);
  window.addEventListener('focus', lookAgain);
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  document.addEventListener('visibilitychange', onVisibility);

  // A pass does this too, but there is none without a connection. Until then this account would see the
  // profile another one left here, and add to it.
  void withLock(lifetime.signal, () => {
    if (!someoneElse(deps)) takeOverProfile(deps);
  }).catch(() => undefined);
  onStatus({ lastSyncedAt: state.account(userId).lastSyncedAt ?? null, ...counts() });
  schedule(0);

  return {
    sync() {
      retryFailed = true;
      return run();
    },
    async flush(ms) {
      if (pendingChanges(deps) === 0) return 0;
      undoWindow = 0;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        // A pass already running may have started before the latest change.
        (running ?? Promise.resolve(true)).then(() => run()),
        new Promise((resolve) => (timeout = setTimeout(resolve, ms))),
      ]);
      clearTimeout(timeout);
      undoWindow = timing.undoWindow;
      return pendingChanges(deps);
    },
    addLocalTrips() {
      adoptLocalTrips(deps);
      return run();
    },
    async deleteCloudData() {
      // Under the lock, and after a running pass: nothing may upload between the two steps.
      await running;
      await withLock(lifetime.signal, async () => {
        await remote.purge();
        if (someoneElse(deps)) throw new Error('Another account is signed in, in another tab.');
        detachAll(deps);
      });
      onStatus({ lastSyncedAt: null, unreadable: 0, rejected: 0, ...counts() });
    },
    stop() {
      lifetime.abort();
      clearTimeout(timer);
      clearInterval(interval);
      for (const off of unsubscribe) off();
      window.removeEventListener('focus', lookAgain);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
