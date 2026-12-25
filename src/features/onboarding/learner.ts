/**
 * Sends the queued signals to `/api/profile/learn` at quiet moments. What comes back is only ever a
 * suggestion for the traveler to accept.
 *
 * Rules: several new actions, or a few and an idle trip page; never more than once per interval;
 * never with learning off, without a model or offline; failures are silent, back off and stop after
 * a few tries until the traveler does something new.
 */

import { learnFromSignals } from '../../lib/trip/signals.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { patchState, readState, useOnboardingState } from './state.ts';

export const LEARN_RULES = {
  /** New actions that are worth sending on their own. */
  batch: 5,
  settleMs: 8_000,
  /** With fewer, wait for a trip page to sit idle. */
  idleMin: 2,
  idleMs: 45_000,
  intervalMs: 4 * 60_000,
  maxBackoffMs: 30 * 60_000,
  maxFailures: 4,
  /** A run that found nothing keeps this many actions, so that a pattern can still build up. */
  keep: 30,
} as const;

const NOTICED_KEPT = 60;

export interface Learner {
  /** A model is available to learn with. */
  setAvailable: (available: boolean) => void;
  /** The traveler moved to another page. */
  pageChanged: () => void;
  /** Cancels a request on its way and resolves once it has settled. */
  halt: () => Promise<void>;
  dispose: () => void;
}

const active = new Set<Learner>();

/** For "delete everything": nothing may come back from a request made before. */
export async function haltLearning(): Promise<void> {
  await Promise.all([...active].map((learner) => learner.halt()));
}

const ACTIVITY = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;

const newestOf = (signals: ReadonlyArray<{ at: string }>): string =>
  signals.reduce((latest, { at }) => (at > latest ? at : latest), '');

export function createLearner(options: { onTripPage: () => boolean }): Learner {
  let available = false;
  let disposed = false;
  let timer: number | undefined;
  let lastActivity = Date.now();
  let queueChangedAt = Date.now();
  let failures = 0;
  let gaveUpAt = '';
  let inFlight: { controller: AbortController; startedAt: number; done: Promise<void> } | null = null;

  /** Milliseconds until a request may be made, `null` while there is no reason to make one. */
  const dueIn = (): number | null => {
    const { learningEnabled, pendingSignals } = useProfileStore.getState();
    if (disposed || inFlight || !available || !learningEnabled || !navigator.onLine) return null;
    const { learnedUpTo = '', learnAttemptAt } = readState();
    const fresh = pendingSignals.filter((signal) => signal.at > learnedUpTo);
    if (fresh.length === 0) return null;
    if (failures >= LEARN_RULES.maxFailures) {
      if (newestOf(fresh) <= gaveUpAt) return null;
      failures = 1;
    }
    let readyAt: number;
    if (fresh.length >= LEARN_RULES.batch) readyAt = queueChangedAt + LEARN_RULES.settleMs;
    else if (pendingSignals.length >= LEARN_RULES.idleMin && options.onTripPage()) {
      readyAt = lastActivity + LEARN_RULES.idleMs;
    } else return null;

    const now = Date.now();
    const wait =
      failures > 0
        ? Math.min(LEARN_RULES.intervalMs * 2 ** (failures - 1), LEARN_RULES.maxBackoffMs)
        : LEARN_RULES.intervalMs;
    // a clock that was set back must not postpone learning forever
    const allowedAt = learnAttemptAt === undefined ? 0 : Math.min(learnAttemptAt, now) + wait;
    return Math.max(0, readyAt - now, allowedAt - now);
  };

  const plan = () => {
    window.clearTimeout(timer);
    const delay = dueIn();
    // the timer only means "look again": whether to send is decided when it fires
    if (delay !== null) timer = window.setTimeout(fire, delay);
  };

  const fire = () => {
    const delay = dueIn();
    if (delay === null) return;
    if (delay > 0) return plan();
    const controller = new AbortController();
    const startedAt = Date.now();
    const done = send(controller.signal, startedAt).finally(() => {
      inFlight = null;
      plan();
    });
    inFlight = { controller, startedAt, done };
  };

  const send = async (signal: AbortSignal, startedAt: number): Promise<void> => {
    useProfileStore.getState().syncFromStorage();
    const { pendingSignals: batch, contradicted, suggestions } = useProfileStore.getState();
    // another tab got here first
    if (batch.length === 0) return;
    patchState({ learnAttemptAt: startedAt });
    try {
      const found = await learnFromSignals({ signal });
      failures = 0;
      patchState({ learnedUpTo: newestOf(batch) });
      const state = useProfileStore.getState();
      const before = new Set(suggestions.map((s) => s.id));
      const added = state.suggestions.filter((s) => !before.has(s.id)).map((s) => s.id);
      if (added.length > 0) {
        patchState({ noticed: [...(readState().noticed ?? []), ...added].slice(-NOTICED_KEPT) });
      }
      const nothingNew = found === 0 && state.contradicted.length === contradicted.length;
      if (nothingNew && (readState().wipedAt ?? 0) < startedAt) {
        state.restoreSignals(batch.slice(-LEARN_RULES.keep));
      }
    } catch {
      // Silent: the signals are back in the queue and nothing the traveler did depends on this.
      if (signal.aborted) return;
      failures += 1;
      if (failures >= LEARN_RULES.maxFailures) gaveUpAt = newestOf(batch);
    }
  };

  const onActivity = () => {
    lastActivity = Date.now();
  };
  const listenerOptions = { capture: true, passive: true };
  for (const type of ACTIVITY) window.addEventListener(type, onActivity, listenerOptions);
  window.addEventListener('online', plan);

  const stopProfile = useProfileStore.subscribe((state, previous) => {
    if (!state.learningEnabled) inFlight?.controller.abort();
    if (state.pendingSignals !== previous.pendingSignals) queueChangedAt = Date.now();
    if (
      state.pendingSignals !== previous.pendingSignals ||
      state.learningEnabled !== previous.learningEnabled
    ) {
      plan();
    }
  });
  // everything was deleted in another tab while a request was on its way
  const stopState = useOnboardingState.subscribe(({ wipedAt }) => {
    if (inFlight && wipedAt !== undefined && wipedAt >= inFlight.startedAt) inFlight.controller.abort();
  });

  const learner: Learner = {
    setAvailable: (value) => {
      available = value;
      plan();
    },
    pageChanged: () => {
      lastActivity = Date.now();
      plan();
    },
    halt: async () => {
      window.clearTimeout(timer);
      inFlight?.controller.abort();
      await inFlight?.done;
      window.clearTimeout(timer);
    },
    dispose: () => {
      disposed = true;
      window.clearTimeout(timer);
      inFlight?.controller.abort();
      for (const type of ACTIVITY) window.removeEventListener(type, onActivity, listenerOptions);
      window.removeEventListener('online', plan);
      stopProfile();
      stopState();
      active.delete(learner);
    },
  };
  active.add(learner);
  return learner;
}
