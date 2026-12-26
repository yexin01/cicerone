/** What can be done with imported places. Each says what happened and offers to take it back. */

import { toast } from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { undoOfLastChange } from '../../lib/trip/undo.ts';
import { countLabel, tripName } from '../../lib/trip/labels.ts';
import { editTrip, recordWishlistSave } from '../../lib/trip/signals.ts';
import type { ExtractedPlace, WishlistItem } from '../../../shared/schemas.ts';
import { useInboxStore } from './inbox.ts';
import { planStops } from './places.ts';

/** Places of one save that say something about the traveler's taste. */
const LEARNED_FROM = 20;

export interface Undoable {
  /** Runs after Undo has taken the change back. */
  onUndo?: () => void;
}

/** Takes back the change just made to a trip, unless something newer happened since. */
function undoLast(tripId: string, { onUndo }: Undoable): () => void {
  const undo = undoOfLastChange(tripId);
  return () => {
    if (undo()) return onUndo?.();
    toast.info('Something changed since, so this was not undone', { description: 'Use Undo in the trip.' });
  };
}

/** "3 places", or what the item itself is when no place was found in it. */
const what = (item: WishlistItem) =>
  item.places?.length ? countLabel(item.places.length, 'place') : 'the note';

/**
 * Adds an import to a trip's saved places. False when the trip would not take it (gone, or shared
 * read-only), after saying so.
 */
export function saveToTrip(tripId: string, item: WishlistItem, options: Undoable = {}): boolean {
  const saved = useTripsStore
    .getState()
    .setWishlist(tripId, (list) => [...list.filter((other) => other.id !== item.id), item], {
      label: `Save ${what(item)}`,
    });
  const trip = useTripsStore.getState().trips[tripId];
  if (!saved || !trip) {
    toast.error('That could not be saved to the trip', {
      description: 'The trip is no longer there, or cannot be changed.',
    });
    return false;
  }
  // one save is one act: a whole list must not push out everything else they showed us
  for (const place of (item.places ?? []).slice(0, LEARNED_FROM)) recordWishlistSave(place, trip.destination);
  toast.success(`Saved ${what(item)} to ${tripName(trip)}`, {
    action: { label: 'Undo', onClick: undoLast(tripId, options) },
  });
  return true;
}

/** Keeps an import on this device until there is a trip for it. */
export function keepForLater(item: WishlistItem, { onUndo }: Undoable = {}): boolean {
  const outcome = useInboxStore.getState().keep(item);
  if (outcome === 'full') {
    toast.error('Your saved-for-later list is full', {
      description: 'Move or remove some of it first. Nothing was thrown away.',
    });
    return false;
  }
  if (outcome === 'not_saved') {
    toast.error('Browser storage is full, so this was not saved', {
      description: 'It stays here to review. Free some space and try again.',
    });
    return false;
  }
  if (outcome === 'session_only') {
    toast.info('Kept only until this tab closes', {
      description: 'This browser is not letting the app save data.',
    });
    return true;
  }
  toast.success(`Saved ${what(item)} for later`, {
    action: {
      label: 'Undo',
      onClick: () => {
        useInboxStore.getState().remove(item.id);
        onUndo?.();
      },
    },
  });
  return true;
}

/** Moves something kept for later into a trip. It leaves the device list only once it is in. */
export function moveToTrip(tripId: string, item: WishlistItem): boolean {
  if (!saveToTrip(tripId, item)) return false;
  // a trip that could not be written to disk must not cost the only stored copy
  if (useTripsStore.getState().persistError) return true;
  useInboxStore.getState().remove(item.id);
  return true;
}

/**
 * Puts places straight into the plan, each on the given day or the one that suits it, as one step
 * that can be undone.
 */
export function addToPlan(
  tripId: string,
  places: readonly ExtractedPlace[],
  item: WishlistItem,
  where: number | 'best',
  options: Undoable = {},
): boolean {
  const trip = useTripsStore.getState().trips[tripId];
  if (!trip || places.length === 0) return false;
  const { ops, days } = planStops(trip, places, item, where);
  const label = `Add ${countLabel(ops.length, 'place')} to the plan`;
  const result = ops.length > 0 ? editTrip(tripId, ops, { label }) : null;
  if (!result?.applied) {
    toast.error('That could not be added to the plan', {
      description: result?.errors[0]?.message ?? 'The trip has no day for it.',
    });
    return false;
  }
  const [first] = days;
  const onto = days.length === 1 ? `day ${first}` : `days ${days.slice(0, -1).join(', ')} and ${days.at(-1)}`;
  toast.success(`Added ${countLabel(result.applied, 'place')} to ${onto}`, {
    action: { label: 'Undo', onClick: undoLast(tripId, options) },
  });
  return true;
}
