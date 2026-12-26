/**
 * What is kept beside a trip (its saved briefing, packing list and ticks) goes when the trip does. A
 * trip opened from a link goes with the page, and has promised to leave nothing.
 * A deletion can be undone while the page lives, so it happens as the page is left. Conversations
 * look after themselves in the same way.
 */

import { useEffect } from 'react';
import { useBriefStore } from '../features/brief/store.ts';
import { useTodayStore } from '../features/today/store.ts';
import { useTripsStore } from '../lib/stores/trips.ts';

export function TripLeftovers() {
  useEffect(() => {
    // only trips seen being removed here: a list that could not be read must not cost anyone a list
    const removed = new Set<string>();
    const unsubscribe = useTripsStore.subscribe((state, previous) => {
      if (state.trips === previous.trips) return;
      for (const id of Object.keys(previous.trips)) if (!Object.hasOwn(state.trips, id)) removed.add(id);
    });
    const onPageHide = (event: PageTransitionEvent) => {
      const { trips, ephemeralSources, persistError } = useTripsStore.getState();
      if (event.persisted || persistError) return;
      const gone = [
        ...[...removed].filter((id) => !Object.hasOwn(trips, id)),
        ...Object.keys(ephemeralSources),
      ];
      if (gone.length === 0) return;
      useBriefStore.getState().forget(gone);
      useTodayStore.getState().forget(gone);
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      unsubscribe();
      window.removeEventListener('pagehide', onPageHide);
    };
  }, []);
  return null;
}
