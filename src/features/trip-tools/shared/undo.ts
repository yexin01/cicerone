/** Traveler edits made from these tools: one undo step each, offered again in a toast. */

import { toast } from '../../../components/ui/index.ts';
import { useTripsStore } from '../../../lib/stores/trips.ts';
import { editTrip } from '../../../lib/trip/signals.ts';
import type { ItineraryOp } from '../../../../shared/ops.ts';

/** Changes with every edit, undo and redo of a trip, but not with background travel data. */
export const revisionOf = (tripId: string): number | undefined =>
  useTripsStore.getState().versions[tripId]?.rev;

/** Takes back the change that was made at `revision`, and nothing newer. */
export function undoIfLatest(tripId: string, revision: number | undefined): boolean {
  if (revisionOf(tripId) !== revision) {
    toast.info('The plan has changed since', { description: 'Use Undo in the trip header to step back.' });
    return false;
  }
  return useTripsStore.getState().undo(tripId) !== null;
}

/** A confirmation with Undo for the change just made. */
export function offerUndo(tripId: string, title: string, description?: string): void {
  const revision = revisionOf(tripId);
  toast.success(title, {
    ...(description ? { description } : {}),
    action: { label: 'Undo', onClick: () => void undoIfLatest(tripId, revision) },
  });
}

export interface EditMessages {
  /** The undo step's name. */
  label: string;
  title: string;
  description?: string | undefined;
}

/** Applies a traveler's edit and offers to undo it. `false` when the plan did not change. */
export function editWithUndo(tripId: string, ops: ItineraryOp[], messages: EditMessages): boolean {
  const before = revisionOf(tripId);
  const result = editTrip(tripId, ops, { label: messages.label });
  if (!result || result.applied === 0 || revisionOf(tripId) === before) {
    toast.error('That change could not be made', {
      ...(result?.errors[0] ? { description: result.errors[0].message } : {}),
    });
    return false;
  }
  offerUndo(tripId, messages.title, messages.description);
  return true;
}
