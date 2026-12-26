/**
 * Mounted once by the shell. It offers the setup to a newcomer on the start page (never over a
 * shared trip, an import or any other link), tells returning travelers once that their profile can
 * be reviewed, and runs the background learner.
 */

import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { toast } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { listTrips, useTripsStore } from '../../lib/stores/trips.ts';
import { useSession } from '../auth/index.ts';
import { LazySetupDialog } from './LazySetupDialog.tsx';
import { createLearner, type Learner } from './learner.ts';
import { canStore, patchState, useOnboardingState } from './state.ts';
import { hasProfileContent, resolveAudience } from './traveler.ts';

/** Where a returning traveler is told about the profile: the pages a visit starts on. */
const NOTE_PAGES = ['/', '/plan', '/trips'];

export function OnboardingGate() {
  const [path, navigate] = useLocation();
  useLearner(path);

  const profile = useProfileStore((s) => s.profile);
  const newerData = useProfileStore((s) => s.persistError?.kind === 'newer_version');
  const session = useSession();
  const audience = useOnboardingState((s) => s.audience);
  const reviewNote = useOnboardingState((s) => s.reviewNote);

  useEffect(() => {
    // the stores read storage as they are created, so this sees what was here before
    resolveAudience(useProfileStore.getState().profile, listTrips(useTripsStore.getState()).length);
  }, [audience]);

  const offer =
    path === '/' &&
    session.status !== 'loading' &&
    audience === 'new' &&
    !profile.onboardingCompleted &&
    !hasProfileContent(profile) &&
    !newerData &&
    canStore();

  // once open it stays until the traveler closes it, even though answering fills the profile
  const [open, setOpen] = useState(false);
  if (offer && !open) setOpen(true);
  // gone by another route, say the browser's back button: nothing was answered, so ask next time
  if (open && path !== '/') setOpen(false);

  useEffect(() => {
    if (reviewNote !== 'due' || !NOTE_PAGES.includes(path)) return;
    patchState({ reviewNote: 'shown' });
    // someone with nothing but trips from before has no profile to check
    const known = hasProfileContent(useProfileStore.getState().profile);
    toast.info(
      known
        ? 'Your travel profile has a new home. Check what Cicerone knows about you.'
        : 'New: tell Cicerone how you like to travel, and its plans fit you better.',
      {
        id: 'profile-review',
        duration: 12_000,
        action: { label: known ? 'Review profile' : 'Set up profile', onClick: () => navigate('/profile') },
      },
    );
  }, [reviewNote, path, navigate]);

  if (!open) return null;
  const leave = (to?: string) => {
    setOpen(false);
    if (to) navigate(to);
  };
  return (
    <LazySetupDialog
      mode="first-visit"
      onClose={() => leave()}
      onPlan={() => leave('/plan')}
      onProfile={() => leave('/profile')}
    />
  );
}

function useLearner(path: string) {
  const capabilities = useCapabilities();
  const available = capabilities.status === 'ready' && capabilities.canPlan;
  const learner = useRef<Learner | null>(null);

  useEffect(() => {
    const created = createLearner({
      onTripPage: () => window.location.pathname.startsWith('/trip/'),
    });
    learner.current = created;
    return () => {
      created.dispose();
      learner.current = null;
    };
  }, []);
  useEffect(() => {
    learner.current?.setAvailable(available);
  }, [available]);
  useEffect(() => {
    learner.current?.pageChanged();
  }, [path]);
}
