/**
 * The part of accounts that only a server with accounts needs, fetched when there is one: syncing
 * while signed in, with news of what it changed. Renders nothing.
 */

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent } from 'react';
import { useLocation } from 'wouter';
import { toast } from '../../components/ui/index.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { hydrateTrip, useHydrationStore } from '../../lib/trip/hydrate.ts';
import { startAuth, useAuthStore } from './authStore.ts';
import { getSyncController, setSyncController, syncState, useCloudStore } from './runtime.ts';
import { startSyncController } from './sync/controller.ts';
import type { SyncReport } from './sync/engine.ts';
import { createSupabaseRemote } from './sync/supabaseRemote.ts';
import { useSupabaseConfig } from './useSession.ts';

/**
 * Deleting while signed out clears this browser, not the account, so signing in brings the trips
 * back. Whoever meant to delete them for good can do it from here.
 */
function askAboutReturned(ids: string[]) {
  const names = ids.flatMap((id) => {
    const trip = useTripsStore.getState().trips[id];
    return trip ? [trip.title || trip.destination] : [];
  });
  const one = names.length === 1;
  toast.info(one ? `“${names[0]}” is back` : `${names.length} trips are back`, {
    id: 'trips-returned',
    description: `Deleted here while you were signed out, but still in your account.`,
    duration: 15_000,
    action: {
      label: one ? 'Delete it' : 'Delete them',
      onClick: () => {
        const restores = ids.map((id) => useTripsStore.getState().deleteTrip(id).restore);
        toast.success(one ? 'Trip deleted' : `${names.length} trips deleted`, {
          action: { label: 'Undo', onClick: () => restores.forEach((restore) => restore()) },
        });
      },
    },
  });
}

export function CloudRuntime() {
  const config = useSupabaseConfig();
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();
  const userId = useAuthStore((s) => s.user?.id ?? null);

  const announce = useEffectEvent((report: SyncReport) => {
    for (const conflict of report.conflicts) {
      toast.info('Kept both versions', {
        id: `conflict-${conflict.copyId}`,
        description: 'It changed in two places. The older one is now a copy.',
        duration: 15_000,
        action: { label: 'Open copy', onClick: () => navigate(`/trip/${conflict.copyId}`) },
      });
    }
    for (const removed of report.removed) {
      toast.info('Deleted on another device', {
        description: `“${removed.title}”`,
        action: { label: 'Keep it', onClick: removed.restore },
      });
    }
    const open = useUiStore.getState().tripId;
    if (open && report.updated.includes(open)) {
      toast.info('This trip was updated from another device', { id: 'trip-updated' });
      void hydrateTrip(open);
    }
    if (report.returned.length > 0) askAboutReturned(report.returned);
    const added = report.added.length - report.returned.length;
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

  return null;
}
