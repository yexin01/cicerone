/**
 * What the traveler does to a plan says what they like. These functions turn edits into
 * `PreferenceSignal`s, queued in the profile store until they are sent to `/api/profile/learn`.
 */

import type { ApplyOpsResult } from '../../../shared/engine/ops.ts';
import type { ItineraryOp } from '../../../shared/ops.ts';
import { affinityKey, isTelling } from '../../../shared/personalization.ts';
import type { PreferenceSignal } from '../../../shared/profile.ts';
import type { Activity, Itinerary, WishlistItem } from '../../../shared/schemas.ts';
import { sanitizeForStorage } from '../../../shared/storage.ts';
import { learnProfile } from '../api/endpoints.ts';
import { getProfileForRequest, useProfileStore } from '../stores/profile.ts';
import type { NewSignal } from '../stores/profile.ts';
import { useTripsStore } from '../stores/trips.ts';
import type { ApplyOptions } from '../stores/trips.ts';
import { withStableIds } from './proposals.ts';

const DESCRIPTION_CHARS = 200;
/** One save is one act: a whole list must not push out everything else the traveler showed us. */
const LEARNED_FROM = 20;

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
 * What leaving out a stop says, if anything. A full day is trimmed far more often than a taste is
 * shown, so only what the plan has none of any more counts: one church less, with others left in it,
 * made room.
 */
function whatIsGone(activity: Activity | undefined, after: Itinerary): Activity | undefined {
  if (!activity) return undefined;
  const left = after.days.flatMap((d) => d.activities);
  const stillThere = new Set(left.flatMap((a) => (a.tags ?? []).map(affinityKey)));
  const gone: Activity = {
    ...activity,
    type: left.some((a) => a.type === activity.type) ? 'custom' : activity.type,
    tags: (activity.tags ?? []).filter((tag) => !stillThere.has(affinityKey(tag))),
  };
  return isTelling(gone) ? gone : undefined;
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
      found.push(signal('removed', whatIsGone(activityOf(old, op.activityId), next), destination));
    } else if (op.op === 'replace_activity') {
      found.push(signal('replaced', whatIsGone(activityOf(old, op.activityId), next), destination));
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

/** What an edit taught. It is taken back when the edit is undone, and learned again on redo. */
function lesson(): { learn: (signals: NewSignal[]) => void; onHistory: ApplyOptions['onHistory'] } {
  let signals: NewSignal[] = [];
  let recorded: PreferenceSignal[] = [];
  const learn = (found: NewSignal[]) => {
    signals = found;
    recorded = signals.flatMap((s) => useProfileStore.getState().recordSignal(s) ?? []);
  };
  const forget = () => {
    for (const signal of recorded.toReversed()) useProfileStore.getState().forgetSignal(signal);
    recorded = [];
  };
  return { learn, onHistory: (direction) => (direction === 'undo' ? forget() : learn(signals)) };
}

export interface EditOptions {
  /** The undo step's name. */
  label?: string;
  /** `false` for a change that was made for another reason than taste, like a closed museum. */
  taste?: false | undefined;
}

/** The traveler's own edit: applies it (one undo step) and records what it says about them. */
export function editTrip(
  tripId: string,
  ops: ItineraryOp[],
  { label, taste }: EditOptions = {},
): ApplyOpsResult | null {
  const trips = useTripsStore.getState();
  trips.syncFromStorage();
  const before = useTripsStore.getState().trips[tripId];
  const { ops: prepared } = withStableIds({ id: '', summary: '', ops });
  const { learn, onHistory } = lesson();
  const result = trips.applyOps(tripId, prepared, {
    source: 'user',
    onHistory,
    ...(label === undefined ? {} : { label }),
  });
  if (taste !== false && before && result && result.applied > 0 && result.itinerary !== before) {
    learn(signalsForOps(before, result.itinerary, prepared, result.errors));
  }
  return result;
}

/**
 * `acceptProposal`, recording what the traveler got added. What a suggestion takes out was the
 * assistant's pick, for the weather, the time or a closure.
 */
export function acceptProposalWithSignals(tripId: string, proposalId: string): ApplyOpsResult | null {
  const trips = useTripsStore.getState();
  trips.syncFromStorage();
  const before = useTripsStore.getState().trips[tripId];
  const proposal = trips.proposalsFor(tripId).find((p) => p.id === proposalId);
  const { learn, onHistory } = lesson();
  const result = trips.acceptProposal(tripId, proposalId, { onHistory });
  if (before && proposal && result && result.applied > 0) {
    const found = signalsForOps(before, result.itinerary, proposal.change.ops, result.errors);
    learn(found.filter(({ kind }) => kind === 'added'));
  }
  return result;
}

/** Adds an idea to a trip's saved places (one undo step) and records that the traveler wanted it. */
export function saveIdea(tripId: string, item: WishlistItem, label: string): boolean {
  const { learn, onHistory } = lesson();
  const add = (list: WishlistItem[]) => [...list.filter((other) => other.id !== item.id), item];
  const saved = useTripsStore.getState().setWishlist(tripId, add, { label, onHistory });
  const trip = useTripsStore.getState().trips[tripId];
  if (!saved || !trip) return false;
  learn(
    (item.places ?? []).slice(0, LEARNED_FROM).map(({ name, note, category, city }) => ({
      kind: 'wishlist',
      activity: {
        title: name,
        type: category ?? 'custom',
        destination: city ?? trip.destination,
        ...(note ? { description: note.slice(0, DESCRIPTION_CHARS) } : {}),
      },
    })),
  );
  return true;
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
