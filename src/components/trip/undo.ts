/** A traveler's change to a trip, confirmed in a toast that can take it back. */

import type { ItineraryOp } from '../../../shared/ops.ts';
import { editTrip, type EditOptions } from '../../lib/trip/signals.ts';
import { revisionOf, undoAt } from '../../lib/trip/undo.ts';
import { toast } from '../ui/toast.ts';

/** One per trip: the change before the last one cannot be taken back from its toast anyway. */
const toastId = (tripId: string) => `trip-change:${tripId}`;

/** Takes back the change that led to `revision`, or says why that is not possible any more. */
export function undoIfLatest(tripId: string, revision: number | undefined): boolean {
  if (undoAt(tripId, revision)) return true;
  toast.info('The plan has changed since', { description: 'Use Undo in the trip to step back.' });
  return false;
}

export interface UndoToastOptions {
  description?: string | undefined;
  /** Runs after Undo has taken the change back. */
  onUndo?: (() => void) | undefined;
}

/** "Removed the Duomo", with Undo. Call right after the change. */
export function toastWithUndo(
  tripId: string,
  title: string,
  { description, onUndo }: UndoToastOptions = {},
): void {
  const revision = revisionOf(tripId);
  toast.success(title, {
    id: toastId(tripId),
    ...(description ? { description } : {}),
    action: {
      label: 'Undo',
      onClick: () => {
        if (undoIfLatest(tripId, revision)) onUndo?.();
      },
    },
  });
}

/** For a change that was taken back another way, or that no longer needs a confirmation. */
export const dismissUndoToast = (tripId: string): void => toast.dismiss(toastId(tripId));

export interface EditMessages extends UndoToastOptions, Pick<EditOptions, 'taste'> {
  /** The undo step's name. */
  label: string;
  title: string;
}

/** Applies a traveler's edit and offers to undo it. False, after saying why, when nothing changed. */
export function editWithUndo(
  tripId: string,
  ops: ItineraryOp[],
  { label, title, taste, ...options }: EditMessages,
): boolean {
  const before = revisionOf(tripId);
  const result = editTrip(tripId, ops, { label, taste });
  if (!result || result.applied === 0 || revisionOf(tripId) === before) {
    toast.error('That change could not be made', {
      ...(result?.errors[0] ? { description: result.errors[0].message } : {}),
    });
    return false;
  }
  toastWithUndo(tripId, title, options);
  return true;
}
