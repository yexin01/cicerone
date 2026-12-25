/**
 * What the onboarding folder remembers on this device: flags, ids and timestamps, nothing about the
 * traveler. Reactive through `useOnboardingState`, shared between tabs through localStorage.
 */

import { z } from 'zod';
import { create } from 'zustand';

export const ONBOARDING_STORAGE_KEY = 'cicerone.onboarding.v1';

const StateSchema = z.object({
  /** Decided on the first visit: who already has a profile or trips is never asked to set up. */
  audience: z.enum(['new', 'returning']).optional().catch(undefined),
  /** The one-time "look over your profile" note: not yet said, said, or closed. */
  reviewNote: z.enum(['due', 'shown', 'done']).optional().catch(undefined),
  /** Suggestion ids that came from watching the traveler (chat asks about its own in the chat). */
  noticed: z.array(z.string()).optional().catch(undefined),
  /** Suggestion ids the trip nudge was closed for. */
  nudgeDismissed: z.array(z.string()).optional().catch(undefined),
  /** Rate limit of the background learner, shared by every tab. */
  learnAttemptAt: z.number().optional().catch(undefined),
  /** Time of the newest action the learner has already sent. */
  learnedUpTo: z.string().optional().catch(undefined),
  /** When the traveler last deleted everything: requests started before are dropped. */
  wipedAt: z.number().optional().catch(undefined),
});
export type OnboardingState = z.infer<typeof StateSchema>;

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(ONBOARDING_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function readState(): OnboardingState {
  const raw = readRaw();
  if (raw === null) return {};
  try {
    return StateSchema.safeParse(JSON.parse(raw)).data ?? {};
  } catch {
    return {};
  }
}

export const useOnboardingState = create<OnboardingState>()(() => readState());

/** Reads storage again: another tab wrote, or a test replaced it. */
export function reloadOnboardingState(): void {
  useOnboardingState.setState(readState(), true);
}

export function patchState(patch: OnboardingState): void {
  const next = { ...readState(), ...patch };
  try {
    window.localStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Without storage the choice lasts as long as the tab.
  }
  useOnboardingState.setState(next, true);
}

/** False where nothing can be saved: asking the same questions on every visit would be worse. */
export function canStore(): boolean {
  try {
    const probe = `${ONBOARDING_STORAGE_KEY}.probe`;
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === ONBOARDING_STORAGE_KEY) reloadOnboardingState();
  });
}
