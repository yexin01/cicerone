/** Who is new here: decided from what is already on this device. */

import type { TravelerProfile } from '../../../shared/profile.ts';
import { patchState, readState } from './state.ts';

/** Whether Cicerone already knows anything about the traveler. */
export function hasProfileContent(profile: TravelerProfile): boolean {
  const { displayName, homeCity, homeAirport, homeCurrency } = profile;
  return (
    [displayName, homeCity, homeAirport, homeCurrency].some(Boolean) ||
    profile.interests.length > 0 ||
    profile.memories.length > 0 ||
    Object.keys(profile.affinities).length > 0 ||
    Object.values(profile.preferences).some((value) => value !== undefined)
  );
}

/**
 * Decided once per device and remembered, so that a trip saved later (say from a shared link) does
 * not turn a newcomer into a returning traveler. Someone who was here before the setup existed skips
 * it and is asked, once, to review their profile.
 */
export function resolveAudience(profile: TravelerProfile, savedTrips: number): 'new' | 'returning' {
  const known = readState().audience;
  if (known) return known;
  const returning = profile.onboardingCompleted || hasProfileContent(profile) || savedTrips > 0;
  const audience = returning ? 'returning' : 'new';
  patchState({ audience, reviewNote: returning && !profile.onboardingCompleted ? 'due' : 'done' });
  return audience;
}
