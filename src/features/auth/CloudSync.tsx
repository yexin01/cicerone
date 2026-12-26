/**
 * Runs beside every screen. Without accounts it only notes deletions. With them it sends the session
 * with API calls, asks for a sign-in when the server does, says how signing in went, offers short
 * share links and fetches the rest (`CloudRuntime`).
 */

import { useEffect, useEffectEvent, useRef } from 'react';
import { API_PATHS } from '../../../shared/api.ts';
import { toast } from '../../components/ui/index.ts';
import { setAuthTokenProvider, setUnauthorizedListener } from '../../lib/api/client.ts';
import { useCapabilities } from '../../lib/config.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { registerShareBackend } from '../share/shareBackend.ts';
import { AuthDialog } from './AuthDialog.tsx';
import {
  REQUIRED_TOKEN_WAIT_MS,
  accessToken,
  dismissReturnError,
  setSignInPrompt,
  signInNeeded,
  startAuth,
  useAuthStore,
} from './authStore.ts';
import { syncState, useCloudStore } from './runtime.ts';
import { shortLinks } from './shortLinks.ts';
import { watchDeletions } from './sync/deletions.ts';
import { useChunk } from './useChunk.ts';
import { useSupabaseConfig } from './useSession.ts';

const loadRuntime = () => import('./CloudRuntime.tsx');

/** Requests the traveler started themselves; a refused one is worth a sign-in dialog. */
const ASKED_FOR: ReadonlySet<string> = new Set([
  API_PATHS.tripsGenerate,
  API_PATHS.tripsRefine,
  API_PATHS.tripsAlternatives,
  API_PATHS.tripsParse,
  API_PATHS.chat,
  API_PATHS.importUrl,
  API_PATHS.importText,
  API_PATHS.importImage,
  API_PATHS.importBooking,
  API_PATHS.inspire,
]);

export function CloudSync() {
  const { authRequired } = useCapabilities();
  const config = useSupabaseConfig();
  const prompt = useAuthStore((s) => s.prompt);
  const runtime = useChunk(loadRuntime, config !== null).value;

  // From the start, before the cloud is known: a deletion made offline counts too.
  useEffect(() => watchDeletions(useTripsStore, syncState), []);

  useEffect(() => {
    if (!config) return undefined;
    setAuthTokenProvider(() => accessToken(authRequired ? REQUIRED_TOKEN_WAIT_MS : undefined));
    return () => setAuthTokenProvider(null);
  }, [config, authRequired]);

  useEffect(() => {
    if (!config) return undefined;
    setUnauthorizedListener((path) => {
      if (!ASKED_FOR.has(path)) return;
      signInNeeded().then(
        (needed) => needed && setSignInPrompt(true),
        () => {},
      );
    });
    // Offline when the page loaded: try again once there is a connection.
    const retry = () => {
      if (useAuthStore.getState().unavailable) startAuth(config).catch(() => {});
    };
    window.addEventListener('online', retry);
    return () => {
      window.removeEventListener('online', retry);
      setUnauthorizedListener(null);
    };
  }, [config]);

  useEffect(() => (config ? registerShareBackend(shortLinks(config)) : undefined), [config]);

  useSignInNews();

  return (
    <>
      {runtime ? <runtime.CloudRuntime /> : null}
      {config ? <AuthDialog open={prompt} onOpenChange={setSignInPrompt} /> : null}
    </>
  );
}

function useSignInNews() {
  const status = useAuthStore((s) => s.status);
  const returned = useAuthStore((s) => s.returned);
  const returnError = useAuthStore((s) => s.returnError);
  const sync = useCloudStore((s) => s.state);

  // Signing in is news; a session restored on page load is not.
  const previous = useRef(status);
  const greeting = useRef(false);
  const announce = useEffectEvent(() => {
    greeting.current = true;
    toast.success('Signed in', { id: 'account', description: 'Getting your trips…' });
  });
  useEffect(() => {
    const was = previous.current;
    previous.current = status;
    if (status === 'signed-in' && was === 'signed-out') announce();
  }, [status]);
  useEffect(() => {
    if (returned) announce();
  }, [returned]);
  // That trips are synced is only said once it is so.
  useEffect(() => {
    if (!greeting.current || sync === 'off' || sync === 'syncing') return;
    greeting.current = false;
    if (sync === 'synced') {
      toast.success('Signed in', { id: 'account', description: 'Your trips are synced.' });
    } else {
      toast.info('Signed in', {
        id: 'account',
        description: useCloudStore.getState().error ?? 'Your trips are synced once you are back online.',
        duration: 10_000,
      });
    }
  }, [sync]);

  useEffect(() => {
    if (!returnError) return;
    toast.error('Sign-in did not work', { id: 'account', description: returnError });
    dismissReturnError();
  }, [returnError]);
}
