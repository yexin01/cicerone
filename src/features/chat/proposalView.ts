/** What a suggested change would do, in words and as the days it leaves behind. Pure. */

import { describeOps } from '../../../shared/engine/ops.ts';
import type { ItineraryOp } from '../../../shared/ops.ts';
import type { Activity, Itinerary } from '../../../shared/schemas.ts';
import type { OpFailure, ProposalPreview } from '../../lib/stores/trips.ts';

export type ChangeKind = 'add' | 'remove' | 'move' | 'time' | 'replace' | 'edit';

export interface ChangeLine {
  /** Position in the change's operations. */
  index: number;
  kind: ChangeKind;
  text: string;
  /** Why it will not be, or was not, applied. */
  refusal?: string;
}

export type RowMark = 'new' | 'moved' | 'retimed' | 'replaced' | 'removed';

export interface PreviewRow {
  id: string;
  time: string;
  title: string;
  mark?: RowMark;
  /** The time or title it had. */
  was?: string;
}

export interface PreviewDay {
  dayNumber: number;
  date: string;
  rows: PreviewRow[];
}

export interface ChangePreview {
  lines: ChangeLine[];
  /** Operations that would apply. */
  applicable: number;
  /** They would, but the plan already is what they would make it. */
  unchanged: boolean;
  counts: { added: number; removed: number; moved: number; retimed: number };
  /** The days that would look different. */
  days: PreviewDay[];
  /** Problems the plan would have that it does not have now. */
  warnings: string[];
  /** What to show on the timeline: a stop of the current plan, else the day. */
  target: { dayNumber?: number; activityId?: string };
  /** The plan is not the one the change was written for. */
  stale: boolean;
}

/** The parts of a plan a suggestion depends on. Start times are left out: routing shifts them. */
export function planSignature(trip: Itinerary): string {
  return JSON.stringify(
    trip.days.map((day) => [
      day.dayNumber,
      day.activities.map((a) => [a.id, a.title, a.type, a.durationMinutes, a.isLocked]),
    ]),
  );
}

const stopsById = (trip: Itinerary) =>
  new Map(
    trip.days.flatMap((day) =>
      day.activities.map((activity) => [activity.id, { activity, dayNumber: day.dayNumber }] as const),
    ),
  );

function kindOf(op: ItineraryOp): ChangeKind {
  switch (op.op) {
    case 'add_activity':
      return 'add';
    case 'remove_activity':
      return 'remove';
    case 'replace_activity':
      return 'replace';
    case 'move_activity':
    case 'reorder_day':
      return 'move';
    case 'update_activity':
      return op.patch.time !== undefined || op.patch.durationMinutes !== undefined ? 'time' : 'edit';
    case 'update_trip':
    case 'update_day':
      return 'edit';
  }
}

/** What an operation was meant to do, for when the plan can no longer describe it. */
function intent(op: ItineraryOp, trip: Itinerary | undefined): string {
  const stops = trip ? stopsById(trip) : undefined;
  const name = (id: string) => {
    const title = stops?.get(id)?.activity.title;
    return title ? `"${title}"` : 'a stop that is no longer there';
  };
  switch (op.op) {
    case 'add_activity':
      return `Add "${op.activity.title}" to Day ${op.dayNumber}`;
    case 'remove_activity':
      return `Remove ${name(op.activityId)}`;
    case 'update_activity':
      return `Change ${name(op.activityId)}`;
    case 'replace_activity':
      return `Replace ${name(op.activityId)} with "${op.activity.title}"`;
    case 'move_activity':
      return `Move ${name(op.activityId)} to Day ${op.toDayNumber}`;
    case 'reorder_day':
      return `Reorder Day ${op.dayNumber}`;
    case 'update_day':
      return `Change Day ${op.dayNumber}`;
    case 'update_trip':
      return 'Change the trip';
  }
}

/**
 * One line per operation, described against `trip`. Without it (the change has been made and the
 * plan before it is gone) each line says what was meant, with names taken from `names`.
 */
export function changeLines(
  trip: Itinerary | undefined,
  ops: ItineraryOp[],
  errors: readonly OpFailure[],
  names: Itinerary | undefined = trip,
): ChangeLine[] {
  const refusals = new Map(errors.map((e) => [e.index, e.message]));
  // a refused operation does not run, so what follows it must not be described as if it had
  const running = ops.filter((_, index) => !refusals.has(index));
  const described = trip ? describeOps(trip, running) : [];
  return ops.map((op, index) => {
    const line = refusals.has(index) ? undefined : described[running.indexOf(op)];
    const cannot = line?.startsWith('Cannot apply: ') ? line.slice('Cannot apply: '.length) : undefined;
    const refusal = refusals.get(index) ?? cannot;
    return {
      index,
      kind: kindOf(op),
      text: line === undefined || cannot !== undefined ? intent(op, names) : line,
      ...(refusal ? { refusal } : {}),
    };
  });
}

const rowOf = (a: Activity): PreviewRow => ({ id: a.id, time: a.time, title: a.title });

function previewDays(before: Itinerary, preview: ProposalPreview): PreviewDay[] {
  const { itinerary: after, diff } = preview;
  const old = stopsById(before);
  const kept = stopsById(after);
  const marks = new Map<string, RowMark>();
  // Later entries win: a new venue says more than its new time.
  for (const id of diff.retimed) marks.set(id, 'retimed');
  for (const id of diff.moved) marks.set(id, 'moved');
  for (const id of diff.replaced) marks.set(id, 'replaced');
  for (const id of diff.added) marks.set(id, 'new');

  const gone = before.days.filter((d) => !after.days.some((day) => day.dayNumber === d.dayNumber));
  return [...after.days, ...gone.map((day) => ({ ...day, activities: [] }))].flatMap((day) => {
    const previous = before.days.find((d) => d.dayNumber === day.dayNumber)?.activities ?? [];
    const rows = day.activities.map((activity): PreviewRow => {
      const mark = marks.get(activity.id);
      const source = old.get(activity.id)?.activity;
      const was =
        mark === 'replaced'
          ? source?.title
          : source && source.time !== activity.time
            ? source.time
            : undefined;
      return { ...rowOf(activity), ...(mark ? { mark } : {}), ...(was ? { was } : {}) };
    });
    // Removed stops stay in the list, struck through, about where they were.
    previous.forEach((activity, index) => {
      if (kept.has(activity.id)) return;
      const earlier = previous.slice(0, index).map((a) => a.id);
      const at = rows.findLastIndex((row) => earlier.includes(row.id));
      rows.splice(at + 1, 0, { ...rowOf(activity), mark: 'removed' });
    });
    const changed = rows.some((row) => row.mark !== undefined || row.was !== undefined);
    return changed ? [{ dayNumber: day.dayNumber, date: day.date, rows }] : [];
  });
}

function newWarnings(before: Itinerary, after: Itinerary): string[] {
  const old = stopsById(before);
  return after.days.flatMap((day) =>
    day.activities.flatMap((activity) => {
      const known = new Set(old.get(activity.id)?.activity.warnings?.map((w) => `${w.code} ${w.message}`));
      return (activity.warnings ?? [])
        .filter((w) => w.severity !== 'info' && !known.has(`${w.code} ${w.message}`))
        .map((w) => `${activity.title}: ${w.message}`);
    }),
  );
}

function targetOf(trip: Itinerary, ops: ItineraryOp[], days: PreviewDay[]): ChangePreview['target'] {
  const stops = stopsById(trip);
  for (const op of ops) {
    if (!('activityId' in op) || op.activityId === undefined) continue;
    const found = stops.get(op.activityId);
    if (found) return { activityId: op.activityId, dayNumber: found.dayNumber };
  }
  const [first] = days;
  return first ? { dayNumber: first.dayNumber } : {};
}

export function previewChange(
  trip: Itinerary,
  ops: ItineraryOp[],
  preview: ProposalPreview,
  basis: string | undefined,
): ChangePreview {
  const days = previewDays(trip, preview);
  const lines = changeLines(trip, ops, preview.errors);
  const { added, removed, moved, retimed } = preview.diff;
  return {
    lines,
    applicable: lines.filter((line) => !line.refusal).length,
    unchanged: preview.itinerary === trip,
    counts: {
      added: added.length,
      removed: removed.length,
      moved: moved.length,
      retimed: retimed.length,
    },
    days,
    warnings: newWarnings(trip, preview.itinerary),
    target: targetOf(trip, ops, days),
    stale: basis !== undefined && basis !== planSignature(trip),
  };
}
