/**
 * Starting a re-plan, keeping what it replaced, and stopping it when its dialog goes away. The run
 * lives in the generation store; this remembers the plan as it was, to say what changed and to undo
 * it.
 */

import { create } from 'zustand';
import { toast } from '../../../components/ui/index.ts';
import { useGenerationStore, type RefineInput } from '../../../lib/stores/generation.ts';
import { useTripsStore } from '../../../lib/stores/trips.ts';
import { revisionOf } from '../../../lib/trip/undo.ts';
import type { Itinerary } from '../../../../shared/schemas.ts';

export interface Outcome {
  /** The run it belongs to. */
  startedAt: string;
  /** The plan that was replaced; `null` when nothing changed. */
  before: Itinerary | null;
  /** The trip's revision right after, which is what Undo may take back. */
  revision: number | undefined;
}

export const useOutcomeStore = create<Record<string, Outcome>>()(() => ({}));

/** Nothing is planned yet on the day, or on any day: there is something to plan, not to change. */
export function isUnplanned(trip: Itinerary, dayNumber: number | undefined): boolean {
  const days = trip.days.filter((d) => dayNumber === undefined || d.dayNumber === dayNumber);
  return days.length > 0 && days.every((d) => d.activities.length === 0);
}

/** Open dialogs per trip. */
const watching = new Map<string, number>();

/** Stops what is still running, and forgets what has been seen. */
function leave(tripId: string): void {
  const { refinements, cancel, dismiss } = useGenerationStore.getState();
  const run = refinements[tripId];
  if (run?.status === 'running') {
    const trip = useTripsStore.getState().trips[tripId];
    const planning = trip && isUnplanned(trip, run.request.dayNumber) ? 'Planning' : 'Re-planning';
    cancel(tripId);
    // A stopped run is kept, so that its wording is there the next time.
    toast.info(`${planning} stopped`, {
      id: `refining-${tripId}`,
      description: 'Your plan is as it was. What you asked for is kept for when you open this again.',
    });
  } else if (run?.status === 'succeeded' || run?.status === 'failed') dismiss(tripId);
}

/** Held by an open dialog. When the last one goes, so does the request behind it. */
export function watch(tripId: string): () => void {
  watching.set(tripId, (watching.get(tripId) ?? 0) + 1);
  return () => {
    watching.set(tripId, (watching.get(tripId) ?? 1) - 1);
    // Deferred, so that being mounted again at once (as React does in development) keeps the run.
    queueMicrotask(() => {
      if (!watching.get(tripId)) leave(tripId);
    });
  };
}

export function startReplan(tripId: string, request: RefineInput): void {
  const startRevision = revisionOf(tripId);
  const promise = useGenerationStore.getState().startRefine(tripId, request);
  const startedAt = useGenerationStore.getState().refinements[tripId]?.startedAt ?? '';

  promise.then(
    () => {
      const revision = revisionOf(tripId);
      // The store records the replaced plan as the latest undo step.
      const replaced = useTripsStore.getState().history[tripId]?.past.at(-1)?.itinerary;
      const before = revision === startRevision ? null : (replaced ?? null);
      useOutcomeStore.setState({ [tripId]: { startedAt, before, revision } });
    },
    // The dialog says why, from the run itself.
    () => undefined,
  );
}
