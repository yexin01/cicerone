import { useLayoutEffect } from 'react';
import { useUiStore } from '../../lib/stores/ui.ts';

/**
 * Hands the view state (selection, open panel, pending questions) to one trip. True once that has
 * happened: render children only then, so nothing left over from another trip can reach them.
 */
export function useTripView(tripId: string, onTaken?: () => void): boolean {
  const ready = useUiStore((s) => s.tripId === tripId);
  useLayoutEffect(() => {
    useUiStore.getState().resetForTrip(tripId);
    onTaken?.();
  }, [tripId, onTaken]);
  return ready;
}
