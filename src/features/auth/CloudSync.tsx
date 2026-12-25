/**
 * Runs beside every screen. Without accounts it only notes deletions. With them it sends the session
 * with API calls, asks for a sign-in when the server does, and fetches the rest (`CloudRuntime`).
 */

import { useEffect } from 'react';
import { API_PATHS } from '../../../shared/api.ts';
import { setAuthTokenProvider, setUnauthorizedListener } from '../../lib/api/client.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { AuthDialog } from './AuthDialog.tsx';
import { accessToken, setSignInPrompt, startAuth, useAuthStore } from './authStore.ts';
import { syncState } from './runtime.ts';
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
  const config = useSupabaseConfig();
  const prompt = useAuthStore((s) => s.prompt);
  const runtime = useChunk(loadRuntime, config !== null).value;

  // From the start, before the cloud is known: a deletion made offline counts too.
  useEffect(() => watchDeletions(useTripsStore, syncState), []);

  useEffect(() => {
    if (!config) return undefined;
    setAuthTokenProvider(accessToken);
    setUnauthorizedListener((path) => {
      if (useAuthStore.getState().status === 'signed-out' && ASKED_FOR.has(path)) {
        setSignInPrompt(true);
      }
    });
    // Offline when the page loaded: try again once there is a connection.
    const retry = () => {
      if (useAuthStore.getState().unavailable) startAuth(config).catch(() => {});
    };
    window.addEventListener('online', retry);
    return () => {
      window.removeEventListener('online', retry);
      setAuthTokenProvider(null);
      setUnauthorizedListener(null);
    };
  }, [config]);

  return (
    <>
      {runtime ? <runtime.CloudRuntime /> : null}
      {config ? <AuthDialog open={prompt} onOpenChange={setSignInPrompt} /> : null}
    </>
  );
}
