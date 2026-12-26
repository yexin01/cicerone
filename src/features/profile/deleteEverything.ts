/**
 * "Delete everything Cicerone knows about me": the profile with its memories and suggestions, the
 * actions waiting to be learned from, conversations, recent place searches, unfinished trip forms,
 * imports saved for later, packing lists, saved briefings and what was ticked off on the road.
 * Saved trips stay: they are the traveler's plans, deleted one by one in "My trips". What sync
 * remembers holds no content and stays, so that the deletion reaches the account too.
 */

import { create } from 'zustand';
import { PROFILE_STORAGE_KEY, useProfileStore } from '../../lib/stores/profile.ts';
import { clearBriefData } from '../brief/store.ts';
import { clearChatHistory } from '../chat/chatStore.ts';
import { CHAT_STORAGE_KEY } from '../chat/storage.ts';
import { clearImportData } from '../import/forget.ts';
import { clearLandingData } from '../landing/forget.ts';
import { haltLearning } from '../onboarding/learner.ts';
import { restoreProfileData } from '../onboarding/restore.ts';
import { patchState, readState } from '../onboarding/state.ts';
import { clearAllRecents } from '../places/recents.ts';
import { clearPlannerData } from '../planner/forget.ts';
import { clearTodayData } from '../today/store.ts';

/** How long a deletion can be taken back. */
export const UNDO_MS = 15_000;

/** The way back from the last deletion, while it is offered; it outlives a visit to another page. */
export const useUndoDelete = create<{ undo: (() => void) | null }>()(() => ({ undo: null }));
let expiry: number | undefined;

export function dropUndoDelete(): void {
  window.clearTimeout(expiry);
  useUndoDelete.setState({ undo: null });
}

export function offerUndoDelete(undo: () => void): void {
  dropUndoDelete();
  useUndoDelete.setState({ undo });
  expiry = window.setTimeout(dropUndoDelete, UNDO_MS);
}

/** What the store set aside when it could not read the profile: still the traveler's data. */
const CORRUPT_KEY = `${PROFILE_STORAGE_KEY}.corrupt`;

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // nothing can be stored here, so nothing is left behind
  }
}

/** Resolves with the way back. */
export async function deleteEverything(): Promise<() => void> {
  // a learn request on its way must not bring anything back
  await haltLearning();
  const store = useProfileStore.getState();
  store.syncFromStorage();
  const { profile, pendingSignals, suggestions, contradicted, rejected, persistError } =
    useProfileStore.getState();
  const newer = persistError?.kind === 'newer_version';
  const keys = [CHAT_STORAGE_KEY, CORRUPT_KEY, ...(newer ? [PROFILE_STORAGE_KEY] : [])];
  const kept = keys.map((key) => [key, read(key)] as const);
  const before = readState();

  // first, so that other tabs drop their requests before they see the empty profile
  patchState({ wipedAt: Date.now() });
  clearChatHistory();
  const restoreOthers = [
    clearAllRecents(),
    clearImportData(),
    clearBriefData(),
    clearTodayData(),
    clearPlannerData(),
    clearLandingData(),
  ];
  write(CORRUPT_KEY, null);
  // a store never writes over data from a newer version of the app, so take it out directly
  if (newer) {
    write(PROFILE_STORAGE_KEY, null);
    useProfileStore.getState().rehydrate();
  }
  useProfileStore.getState().resetProfile();
  // they asked for a clean slate, not for the setup again
  useProfileStore.getState().completeOnboarding();
  patchState({
    audience: 'returning',
    reviewNote: 'done',
    noticed: [],
    nudgeDismissed: [],
    learnAttemptAt: undefined,
    learnedUpTo: undefined,
  });

  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    for (const [key, value] of kept) write(key, value);
    for (const restore of restoreOthers) restore();
    patchState({
      audience: before.audience,
      reviewNote: before.reviewNote,
      noticed: before.noticed,
      nudgeDismissed: before.nudgeDismissed,
      learnAttemptAt: before.learnAttemptAt,
      learnedUpTo: before.learnedUpTo,
    });
    if (newer) useProfileStore.getState().rehydrate();
    else restoreProfileData(() => ({ profile, pendingSignals, suggestions, contradicted, rejected }));
  };
}
