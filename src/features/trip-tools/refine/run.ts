/**
 * Starting a re-plan and keeping what it replaced. The run itself lives in the generation store, so
 * it outlives the dialog; this remembers the plan as it was, to say what changed and to undo it.
 */

import { create } from 'zustand';
import { toast } from '../../../components/ui/index.ts';
import { useGenerationStore, type RefineInput } from '../../../lib/stores/generation.ts';
import { useTripsStore } from '../../../lib/stores/trips.ts';
import type { Itinerary } from '../../../../shared/schemas.ts';
import { offerUndo, revisionOf } from '../shared/undo.ts';

export interface Outcome {
  /** The run it belongs to. */
  startedAt: string;
  /** The plan that was replaced; `null` when nothing changed. */
  before: Itinerary | null;
  /** The trip's revision right after, which is what Undo may take back. */
  revision: number | undefined;
}

export const useOutcomeStore = create<Record<string, Outcome>>()(() => ({}));

/** Open dialogs per trip: while there is one, it reports the result itself. */
const watching = new Map<string, number>();

export function watch(tripId: string): () => void {
  watching.set(tripId, (watching.get(tripId) ?? 0) + 1);
  return () => void watching.set(tripId, (watching.get(tripId) ?? 1) - 1);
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
      if (watching.get(tripId)) return;
      toast.dismiss(`refining-${tripId}`);
      const summary = useGenerationStore.getState().refinements[tripId]?.changeSummary ?? undefined;
      useGenerationStore.getState().dismiss(tripId);
      if (before) offerUndo(tripId, 'Plan updated', summary);
      else toast.info('Nothing needed to change', summary ? { description: summary } : {});
    },
    () => {
      // Shown in the dialog; the toast is for someone who has closed it. A stop is not a failure.
      const run = useGenerationStore.getState().refinements[tripId];
      if (watching.get(tripId) || run?.status !== 'failed') return;
      toast.dismiss(`refining-${tripId}`);
      toast.error('Re-planning did not work', run.error ? { description: run.error.message } : {});
    },
  );
}
