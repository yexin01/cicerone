/**
 * Changes suggested by the chat agent. A proposal was written against the trip as it was then, so
 * before it is applied each operation is checked against the trip as it is now.
 */

import { newId } from '../../../shared/id.ts';
import type { ItineraryOp, ProposedChange } from '../../../shared/ops.ts';
import type { Itinerary } from '../../../shared/schemas.ts';

export type ProposalStatus = 'pending' | 'applied' | 'rejected' | 'failed';

export interface OpFailure {
  /** Position of the operation in `change.ops`. */
  index: number;
  message: string;
}

/** What the operations pointed at when they were proposed. */
export interface ProposalBasis {
  stops: Record<string, { title: string; dayNumber: number; placeId: string | undefined }>;
  dayOrders: Record<number, string>;
  startDate: string | undefined;
}

export interface TripProposal {
  id: string;
  tripId: string;
  change: ProposedChange;
  status: ProposalStatus;
  /** Chat message the proposal belongs to. */
  messageId?: string;
  createdAt: string;
  /** Why operations could not be applied, after accepting. */
  errors: OpFailure[];
  basis: ProposalBasis;
}

/** New stops get their ids up front, so preview and accept produce the same trip. */
export function withStableIds(change: ProposedChange): ProposedChange {
  return {
    ...change,
    ops: change.ops.map((op) =>
      op.op === 'add_activity' && op.activityId === undefined ? { ...op, activityId: newId('act') } : op,
    ),
  };
}

function locate(itinerary: Itinerary, id: string) {
  for (const day of itinerary.days) {
    const activity = day.activities.find((a) => a.id === id);
    if (activity) return { activity, dayNumber: day.dayNumber };
  }
  return null;
}

const orderOf = (itinerary: Itinerary, dayNumber: number) =>
  itinerary.days
    .find((d) => d.dayNumber === dayNumber)
    ?.activities.map((a) => a.id)
    .join(' ') ?? '';

export function proposalBasis(itinerary: Itinerary, ops: ItineraryOp[]): ProposalBasis {
  const basis: ProposalBasis = { stops: {}, dayOrders: {}, startDate: itinerary.startDate };
  for (const op of ops) {
    if (op.op === 'reorder_day') basis.dayOrders[op.dayNumber] = orderOf(itinerary, op.dayNumber);
    if (!('activityId' in op) || op.activityId === undefined) continue;
    const found = locate(itinerary, op.activityId);
    if (!found) continue;
    basis.stops[op.activityId] = {
      title: found.activity.title,
      dayNumber: found.dayNumber,
      placeId: found.activity.place?.id,
    };
  }
  return basis;
}

function staleReason(itinerary: Itinerary, op: ItineraryOp, basis: ProposalBasis): string | null {
  if (op.op === 'reorder_day') {
    return orderOf(itinerary, op.dayNumber) === basis.dayOrders[op.dayNumber]
      ? null
      : `Day ${op.dayNumber} changed after this was suggested.`;
  }
  if (op.op === 'update_trip') {
    return op.patch.startDate !== undefined && itinerary.startDate !== basis.startDate
      ? 'The trip dates changed after this was suggested.'
      : null;
  }
  if (op.op === 'update_day' || op.op === 'add_activity') return null;
  const before = basis.stops[op.activityId];
  const now = locate(itinerary, op.activityId);
  // A stop that is gone altogether is reported by the reducer.
  if (!before || !now) return null;
  const same =
    now.activity.title === before.title &&
    now.dayNumber === before.dayNumber &&
    // Verification may add a place later; only a different one means a different stop.
    (before.placeId === undefined || now.activity.place?.id === before.placeId);
  return same ? null : `"${before.title}" changed after this was suggested.`;
}

export interface ProposalPlan {
  ops: ItineraryOp[];
  /** Index in `change.ops` of each entry of `ops`. */
  indices: number[];
  stale: OpFailure[];
}

export function planProposal(itinerary: Itinerary, proposal: TripProposal): ProposalPlan {
  const plan: ProposalPlan = { ops: [], indices: [], stale: [] };
  proposal.change.ops.forEach((op, index) => {
    const reason = staleReason(itinerary, op, proposal.basis);
    if (reason) plan.stale.push({ index, message: reason });
    else {
      plan.ops.push(op);
      plan.indices.push(index);
    }
  });
  return plan;
}
