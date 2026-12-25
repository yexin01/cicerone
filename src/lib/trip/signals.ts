/**
 * What the traveler does to a plan says what they like. These functions turn edits into
 * `PreferenceSignal`s, queued in the profile store until they are sent to `/api/profile/learn`.
 */

import type { ApplyOpsResult } from '../../../shared/engine/ops.ts';
import type { ItineraryOp } from '../../../shared/ops.ts';
import type { Activity, ExtractedPlace, Itinerary } from '../../../shared/schemas.ts';
import { sanitizeForStorage } from '../../../shared/storage.ts';
import { learnProfile } from '../api/endpoints.ts';
import { getProfileForRequest, useProfileStore } from '../stores/profile.ts';
import type { NewSignal } from '../stores/profile.ts';
import { useTripsStore } from '../stores/trips.ts';
import { withStableIds } from './proposals.ts';

const DESCRIPTION_CHARS = 200;

function activityOf(itinerary: Itinerary, id: string | undefined): Activity | undefined {
  return itinerary.days.flatMap((d) => d.activities).find((a) => a.id === id);
}

function signal(
  kind: NewSignal['kind'],
  activity: Activity | undefined,
  destination: string,
): NewSignal | null {
  // Flights, check-ins and blocked time say nothing about taste.
  if (!activity || ['logistics', 'transport', 'blocked'].includes(activity.type)) return null;
  return {
    kind,
    activity: {
      title: activity.title,
      type: activity.type,
      destination,
      ...(activity.tags?.length ? { tags: activity.tags } : {}),
      ...(activity.description ? { description: activity.description.slice(0, DESCRIPTION_CHARS) } : {}),
    },
  };
}

/**
 * The signals in a set of applied operations. Signals are persisted, so they are read from the
 * trip as it would be stored (`before` / `after` are passed through `sanitizeForStorage`).
 */
export function signalsForOps(
  before: Itinerary,
  after: Itinerary,
  ops: readonly ItineraryOp[],
  errors: ApplyOpsResult['errors'] = [],
): NewSignal[] {
  const now = new Date().toISOString();
  const old = sanitizeForStorage(before, { now });
  const next = sanitizeForStorage(after, { now });
  const failed = new Set(errors.map((e) => e.index));
  const { destination } = before;

  return ops.flatMap((op, index) => {
    if (failed.has(index)) return [];
    const found: Array<NewSignal | null> = [];
    if (op.op === 'add_activity') {
      found.push(signal('added', activityOf(next, op.activityId), destination));
    } else if (op.op === 'remove_activity') {
      found.push(signal('removed', activityOf(old, op.activityId), destination));
    } else if (op.op === 'replace_activity') {
      found.push(signal('replaced', activityOf(old, op.activityId), destination));
      found.push(signal('added', activityOf(next, op.activityId), destination));
    } else if (op.op === 'update_activity') {
      const was = activityOf(old, op.activityId);
      const { feedback, isLocked } = op.patch;
      if ((feedback === 'like' || feedback === 'dislike') && was?.feedback !== feedback) {
        found.push(signal(feedback, was, destination));
      }
      if (isLocked === true && was?.isLocked === false) found.push(signal('locked', was, destination));
    }
    return found.filter((s) => s !== null);
  });
}

function record(signals: NewSignal[]): void {
  const { recordSignal } = useProfileStore.getState();
  for (const entry of signals) recordSignal(entry);
}

/** The traveler's own edit: applies it (one undo step) and records what it says about them. */
export function editTrip(
  tripId: string,
  ops: ItineraryOp[],
  options: { label?: string } = {},
): ApplyOpsResult | null {
  const trips = useTripsStore.getState();
  trips.syncFromStorage();
  const before = useTripsStore.getState().trips[tripId];
  const { ops: prepared } = withStableIds({ id: '', summary: '', ops });
  const result = trips.applyOps(tripId, prepared, { source: 'user', ...options });
  if (before && result && result.applied > 0 && result.itinerary !== before) {
    record(signalsForOps(before, result.itinerary, prepared, result.errors));
  }
  return result;
}

/** `acceptProposal`, recording that the traveler wanted these changes. */
export function acceptProposalWithSignals(tripId: string, proposalId: string): ApplyOpsResult | null {
  const trips = useTripsStore.getState();
  trips.syncFromStorage();
  const before = useTripsStore.getState().trips[tripId];
  const proposal = trips.proposalsFor(tripId).find((p) => p.id === proposalId);
  const result = trips.acceptProposal(tripId, proposalId);
  if (before && proposal && result && result.applied > 0) {
    record(signalsForOps(before, result.itinerary, proposal.change.ops, result.errors));
  }
  return result;
}

/** Call when the traveler saves an idea to a trip's wishlist. */
export function recordWishlistSave(
  place: Pick<ExtractedPlace, 'name' | 'note' | 'category' | 'city'>,
  destination?: string,
): void {
  const where = place.city ?? destination;
  record([
    {
      kind: 'wishlist',
      activity: {
        title: place.name,
        type: place.category ?? 'custom',
        ...(where ? { destination: where } : {}),
        ...(place.note ? { description: place.note.slice(0, DESCRIPTION_CHARS) } : {}),
      },
    },
  ]);
}

/**
 * Sends the queued signals and stores what comes back as suggestions to approve. Resolves with the
 * number of suggestions. On failure the signals go back in the queue and the error is thrown.
 */
export async function learnFromSignals(options: { signal?: AbortSignal } = {}): Promise<number> {
  const signals = useProfileStore.getState().takeSignals();
  if (signals.length === 0) return 0;
  try {
    const response = await learnProfile({ profile: getProfileForRequest(), signals }, options);
    useProfileStore.getState().addSuggestions(response.suggestions, response.contradicted);
    return response.suggestions.length;
  } catch (error) {
    useProfileStore.getState().restoreSignals(signals);
    throw error;
  }
}
