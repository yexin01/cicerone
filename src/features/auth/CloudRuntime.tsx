/**
 * The part of accounts that only a server with accounts needs: syncing while signed in, short share
 * links and the news about both. Renders nothing.
 */

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useRef } from 'react';
import { useLocation } from 'wouter';
import { toast } from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { hydrateTrip, useHydrationStore } from '../../lib/trip/hydrate.ts';
import { registerShareBackend } from '../share/index.ts';
import { dismissReturnError, startAuth, useAuthStore } from './authStore.ts';
import { getSyncController, setSyncController, syncState, useCloudStore } from './runtime.ts';
import { createShareBackend } from './shareBackend.ts';
import { startSyncController } from './sync/controller.ts';
import type { SyncReport } from './sync/engine.ts';
import { createSupabaseRemote } from './sync/supabaseRemote.ts';
import { useSupabaseConfig } from './useSession.ts';

export function CloudRuntime() {
  const config = useSupabaseConfig();
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();
  const status = useAuthStore((s) => s.status);
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const returned = useAuthStore((s) => s.returned);
  const returnError = useAuthStore((s) => s.returnError);

  useEffect(() => {
    if (!config) return undefined;
    return registerShareBackend(
      createShareBackend({
        client: () => startAuth(config),
        userId: () => useAuthStore.getState().user?.id ?? null,
        sync: () => getSyncController()?.sync() ?? Promise.resolve(false),
        trips: useTripsStore,
        state: syncState,
      }),
    );
  }, [config]);

  const announce = useEffectEvent((report: SyncReport) => {
    for (const conflict of report.conflicts) {
      toast.info('Kept both versions', {
        id: `conflict-${conflict.copyId}`,
        description: `A trip changed in two places. The older version is “${conflict.title}”.`,
        duration: 15_000,
        action: { label: 'Open copy', onClick: () => navigate(`/trip/${conflict.copyId}`) },
      });
    }
    for (const removed of report.removed) {
      toast.info(`“${removed.title}” was deleted on another device`, {
        action: { label: 'Keep it', onClick: removed.restore },
      });
    }
    const open = useUiStore.getState().tripId;
    if (open && report.updated.includes(open)) {
      toast.info('This trip was updated from another device', { id: 'trip-updated' });
      void hydrateTrip(open);
    }
    const added = report.added.length;
    if (added > 0) {
      toast.success(
        added === 1 ? 'Added a trip from your account' : `Added ${added} trips from your account`,
        { id: 'trips-added' },
      );
    }
  });

  useEffect(() => {
    if (!config || !userId) return undefined;
    let stopped = false;
    startAuth(config)
      .then((client) => {
        if (stopped) return;
        setSyncController(
          startSyncController({
            userId,
            trips: useTripsStore,
            profile: useProfileStore,
            state: syncState,
            remote: (signal) => createSupabaseRemote(client, userId, signal),
            onStatus: (patch) => useCloudStore.setState(patch),
            onReport: (report) => announce(report),
          }),
        );
      })
      .catch(() => {});
    return () => {
      stopped = true;
      getSyncController()?.stop();
      setSyncController(null);
    };
  }, [config, userId]);

  // What was refused for want of a token is asked again now that there is one.
  useEffect(() => {
    if (!userId) return;
    for (const [tripId, hydration] of Object.entries(useHydrationStore.getState().byTrip)) {
      if (hydration.error?.code === 'unauthorized') void hydrateTrip(tripId, { force: true });
    }
    void queryClient.resetQueries({
      predicate: (query) => {
        const error = query.state.error as { code?: unknown } | null;
        return error?.code === 'unauthorized';
      },
    });
  }, [userId, queryClient]);

  // Signing in is news; a session restored on page load is not.
  const previous = useRef(status);
  useEffect(() => {
    const was = previous.current;
    previous.current = status;
    if (status === 'signed-in' && was === 'signed-out') announceSignIn();
  }, [status]);
  useEffect(() => {
    if (returned) announceSignIn();
  }, [returned]);

  useEffect(() => {
    if (!returnError) return;
    toast.error('Sign-in did not work', { id: 'account', description: returnError });
    dismissReturnError();
  }, [returnError]);

  return null;
}

function announceSignIn() {
  toast.success('Signed in', { id: 'account', description: 'Your trips are now synced.' });
}
