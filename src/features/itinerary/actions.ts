/**
 * Every change the traveler makes from the timeline. All of them go through `editTrip` (one undo
 * step each, never respecting locks: the traveler is the one deciding), and say what happened.
 */

import { dismissUndoToast, toastWithUndo } from '../../components/trip/undo.ts';
import { toast } from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { paidFor } from '../../lib/trip/labels.ts';
import { editTrip, type EditOptions } from '../../lib/trip/signals.ts';
import { revisionOf } from '../../lib/trip/undo.ts';
import type { ActivityPatch, ItineraryOp, NewActivity } from '../../../shared/ops.ts';
import type { Activity, Itinerary } from '../../../shared/schemas.ts';
import { locate, stopDrop, type DragSource, type DropTarget } from './model/drag.ts';
import { addStopOp, clearDay, copyOf, moveStep, type Placement } from './model/edits.ts';
import { startOf } from './model/lookups.ts';
import type { CardFix } from './model/warnings.ts';
import { bestDayFor, ideaActivity, savedIdeas, type SavedIdea } from './model/wishlist.ts';

/** What the workspace does for the actions: focus, announcements and which dialog is open. */
export interface ActionHost {
  /** The first of these that exists and is enabled gets focus after the next render. */
  focus: (keys: string[]) => void;
  announce: (message: string) => void;
}

export type ItineraryActions = ReturnType<typeof createActions>;

const sentences = (...parts: Array<string | null>) => parts.filter(Boolean).join(' ') || undefined;

const tripOf = (tripId: string): Itinerary | undefined => {
  const { trips } = useTripsStore.getState();
  return Object.hasOwn(trips, tripId) ? trips[tripId] : undefined;
};

export function createActions(tripId: string, host: ActionHost) {
  /**
   * Applies operations as one step. `null`, with a message, when they could not be applied; `same`
   * when the plan already was like that, so that no Undo is offered that would take back the
   * change before.
   */
  const apply = (
    ops: ItineraryOp[],
    label: string,
    options: Pick<EditOptions, 'taste'> = {},
  ): 'changed' | 'same' | null => {
    const before = revisionOf(tripId);
    if (before === undefined || ops.length === 0) return null;
    const result = editTrip(tripId, ops, { label, ...options });
    if (!result?.applied) {
      toast.error(result?.errors[0]?.message ?? 'That change could not be made.');
      return null;
    }
    return revisionOf(tripId) === before ? 'same' : 'changed';
  };

  /** What was paid for a stop goes with it, and the totals change: better said than found out. */
  const unpaid = (stops: Activity[]) => {
    const paid = paidFor(stops, tripOf(tripId)?.currency ?? '');
    return paid && `${paid} is no longer counted.`;
  };

  const find = (activityId: string) => {
    const trip = tripOf(tripId);
    return trip ? locate(trip, activityId) : null;
  };

  /** "Now 10:15." after an edit that may have changed when a stop happens. */
  const nowAt = (activityId: string) => {
    const trip = tripOf(tripId);
    const time = trip && startOf(trip, activityId);
    return time ? ` Now at ${time}.` : '';
  };

  const update = (activity: Activity, patch: ActivityPatch, label: string) =>
    apply([{ op: 'update_activity', activityId: activity.id, patch }], label);

  const actions = {
    apply,

    /** `from` says where the focus should stay: on the arrows, or on the menu that was used. */
    step(activityId: string, step: -1 | 1, from: 'arrows' | 'menu' = 'arrows') {
      const found = find(activityId);
      const move = found && moveStep(found.day, activityId, step);
      if (!found || !move) return;
      const label = `Move ${found.activity.title} ${step < 0 ? 'up' : 'down'}`;
      if (!apply(move.ops, label)) return;
      host.announce(
        `Moved ${found.activity.title} to position ${move.position} of ${move.count}.${nowAt(activityId)}`,
      );
      const keys = [`up:${activityId}`, `down:${activityId}`];
      if (step > 0) keys.reverse();
      host.focus(from === 'menu' ? [`menu:${activityId}`] : keys);
    },

    /** To a position, or to where it fits best on another day. True when it is somewhere else now. */
    moveTo(activityId: string, toDayNumber: number, toIndex?: number) {
      const trip = tripOf(tripId);
      const found = find(activityId);
      if (!trip || !found) return false;
      const { day, activity } = found;
      const label =
        day.dayNumber === toDayNumber
          ? `Reorder ${activity.title}`
          : `Move ${activity.title} to day ${toDayNumber}`;
      const op: ItineraryOp = {
        op: 'move_activity',
        activityId,
        toDayNumber,
        ...(toIndex === undefined ? {} : { toIndex }),
      };
      const done = apply([op], label);
      if (!done) return false;
      host.announce(
        done === 'same' ? `${activity.title} is already there.` : `${label}.${nowAt(activityId)}`,
      );
      host.focus([`title:${activityId}`, `day:${toDayNumber}`, `day:${day.dayNumber}`]);
      return done === 'changed';
    },

    drop(source: DragSource, target: DropTarget) {
      const trip = tripOf(tripId);
      if (!trip) return;
      if (source.kind === 'idea') {
        const idea = savedIdeas(trip.wishlist).find((i) => i.key === source.key);
        if (idea) actions.addIdea(idea, target.dayNumber, target.kind === 'slot' ? target.index : undefined);
        return;
      }
      const op = stopDrop(trip, source.activityId, target);
      if (op?.op !== 'move_activity') return;
      const title = locate(trip, source.activityId)?.activity.title ?? 'stop';
      if (actions.moveTo(op.activityId, op.toDayNumber, op.toIndex)) {
        toastWithUndo(tripId, `Moved ${title}`, { description: `Day ${op.toDayNumber}` });
      }
    },

    toggleLock(activityId: string) {
      const activity = find(activityId)?.activity;
      if (!activity) return;
      const lock = !activity.isLocked;
      if (update(activity, { isLocked: lock }, `${lock ? 'Lock' : 'Unlock'} ${activity.title}`)) {
        host.announce(
          lock ? `${activity.title} is locked in place.` : `${activity.title} can be moved again.`,
        );
        host.focus([`lock:${activityId}`]);
      }
    },

    toggleMustDo(activityId: string) {
      const activity = find(activityId)?.activity;
      if (!activity) return;
      const must = activity.isMandatory !== true;
      const label = must ? `Mark ${activity.title} as a must-do` : `Make ${activity.title} optional`;
      if (update(activity, { isMandatory: must }, label)) host.announce(`${label}.`);
    },

    /** Pressing the chosen one again takes it back. */
    feedback(activityId: string, value: 'like' | 'dislike') {
      const activity = find(activityId)?.activity;
      if (!activity) return;
      const next = activity.feedback === value ? 'neutral' : value;
      const label =
        next === 'neutral'
          ? `Clear feedback on ${activity.title}`
          : `${next === 'like' ? 'Like' : 'Dislike'} ${activity.title}`;
      if (update(activity, { feedback: next }, label)) host.announce(`${label}.`);
    },

    duplicate(activityId: string) {
      const found = find(activityId);
      if (!found) return;
      const label = `Duplicate ${found.activity.title}`;
      const op: ItineraryOp = {
        op: 'add_activity',
        dayNumber: found.day.dayNumber,
        afterActivityId: activityId,
        activity: copyOf(found.activity),
      };
      if (apply([op], label)) host.announce(`Added a copy of ${found.activity.title} after it.`);
    },

    remove(activityId: string) {
      const found = find(activityId);
      if (!found) return;
      const { day, index, activity } = found;
      const neighbour = day.activities[index + 1] ?? day.activities[index - 1];
      if (!apply([{ op: 'remove_activity', activityId }], `Remove ${activity.title}`)) return;
      host.focus([`title:${neighbour?.id ?? ''}`, `add:${day.dayNumber}`, `day:${day.dayNumber}`]);
      toastWithUndo(tripId, `Removed ${activity.title}`, {
        description: sentences(
          activity.isLocked ? 'It was locked.' : activity.isMandatory ? 'It was a must-do.' : null,
          unpaid([activity]),
        ),
      });
    },

    clear(dayNumber: number) {
      const day = tripOf(tripId)?.days.find((d) => d.dayNumber === dayNumber);
      if (!day) return;
      const { ops, kept } = clearDay(day);
      const gone = day.activities.filter((a) =>
        ops.some((op) => op.op === 'remove_activity' && op.activityId === a.id),
      );
      if (ops.length === 0) {
        toast.info(`Nothing to clear: every stop on day ${dayNumber} is locked or a must-do.`);
        return;
      }
      if (!apply(ops, `Clear day ${dayNumber}`, { taste: false })) return;
      host.focus([`add:${dayNumber}`, `day:${dayNumber}`]);
      toastWithUndo(tripId, `Cleared day ${dayNumber}`, {
        description: sentences(
          kept > 0 ? `${kept} locked or must-do ${kept === 1 ? 'stop' : 'stops'} stayed.` : null,
          unpaid(gone),
        ),
      });
    },

    /**
     * The traveler's own change to a stop. When a time was asked for and the schedule could not
     * honour it, says what happened instead.
     */
    edit(activityId: string, patch: ActivityPatch) {
      const activity = find(activityId)?.activity;
      if (!activity || !update(activity, patch, `Edit ${patch.title ?? activity.title}`)) return false;
      const trip = tripOf(tripId);
      const actual = trip && startOf(trip, activityId);
      if (patch.time && actual && actual !== patch.time) {
        toast.info(`${patch.title ?? activity.title} starts at ${actual}, not ${patch.time}`, {
          description: 'What comes before it is not over by then.',
        });
      }
      host.announce(`Saved ${patch.title ?? activity.title}.${nowAt(activityId)}`);
      return true;
    },

    /** A fix offered next to a warning. */
    fix(activityId: string, { ops, label, alsoMoves }: Extract<CardFix, { kind: 'apply' }>) {
      const day = find(activityId)?.day.dayNumber;
      const done = apply(ops, label, { taste: false });
      if (!done) return;
      host.announce(`${label}.`);
      // Taken out, or on a day that is not on screen, the stop is gone: stay on its day.
      host.focus([`title:${activityId}`, `add:${day}`, `day:${day}`]);
      if (done !== 'changed') return;
      const description = alsoMoves.length > 0 ? `Also moved ${alsoMoves.join(', ')}.` : undefined;
      toastWithUndo(tripId, label, { description });
    },

    travelBy(fromId: string, optionId: string) {
      const from = find(fromId)?.activity;
      const option = from?.leg?.options.find((o) => o.id === optionId);
      if (!from || !option) return;
      if (update(from, { selectedTransportOptionId: optionId }, `Travel by ${option.label.toLowerCase()}`)) {
        host.announce(`Travel after ${from.title} is now by ${option.label.toLowerCase()}.`);
        host.focus([`travel:${fromId}`]);
      }
    },

    editDay(dayNumber: number, patch: { title: string; summary: string }) {
      if (apply([{ op: 'update_day', dayNumber, patch }], `Edit day ${dayNumber}`)) {
        host.announce(`Saved day ${dayNumber}.`);
      }
    },

    /** Returns the new stop's id. */
    add(draft: NewActivity, placement: Placement): string | null {
      const trip = tripOf(tripId);
      const day = trip?.days.find((d) => d.dayNumber === placement.dayNumber);
      if (!trip || !day) return null;
      const known = new Set(trip.days.flatMap((d) => d.activities.map((a) => a.id)));
      const op = addStopOp(trip, day, draft, placement);
      if (!apply([op], `Add ${draft.title} to day ${day.dayNumber}`)) return null;
      const added = tripOf(tripId)
        ?.days.flatMap((d) => d.activities)
        .find((a) => !known.has(a.id));
      if (!added) return null;
      host.announce(`Added ${draft.title} to day ${day.dayNumber}.${nowAt(added.id)}`);
      useUiStore.getState().select(added.id);
      host.focus([`title:${added.id}`, `day:${day.dayNumber}`]);
      return added.id;
    },

    /** A saved place joins a day: the given one, or the one its neighbours make the best fit. */
    addIdea(idea: SavedIdea, dayNumber?: number, index?: number) {
      const trip = tripOf(tripId);
      if (!trip) return;
      const best = dayNumber === undefined ? bestDayFor(trip, idea) : null;
      const target = dayNumber ?? best?.dayNumber;
      if (target === undefined) return;
      const stop = ideaActivity(idea);
      // dropped between two stops, it goes there and not to the usual hour of such a meal
      if (index !== undefined) delete stop.time;
      const added = actions.add(stop, { dayNumber: target, ...(index === undefined ? {} : { index }) });
      if (!added) return;
      toastWithUndo(tripId, `Added ${idea.name} to day ${target}`, {
        description:
          best?.reason === 'near'
            ? 'Its stops are the closest.'
            : best?.reason === 'city'
              ? `It is the day in ${idea.city}.`
              : best
                ? 'Where it is relative to your stops is unknown, so it went to the emptiest day.'
                : undefined,
      });
    },

    details(activityId: string) {
      const found = find(activityId);
      if (!found) return;
      const { activity, day } = found;
      const ui = useUiStore.getState();
      ui.select(activity.id);
      ui.openDetails({
        activityId: activity.id,
        name: activity.title,
        forDate: day.date,
        ...(activity.place ? { place: activity.place } : {}),
      });
    },

    ask(activityId: string) {
      const found = find(activityId);
      if (!found) return;
      useUiStore.getState().askAssistant({
        activityId,
        dayNumber: found.day.dayNumber,
        text: `About ${found.activity.title}: `,
      });
    },

    history(direction: 'undo' | 'redo') {
      const label = useTripsStore.getState()[direction](tripId);
      if (!label) return;
      // An "Undo" offered for the step just taken back has nothing left to offer.
      dismissUndoToast(tripId);
      const message = `${direction === 'undo' ? 'Undone' : 'Redone'}: ${label}`;
      // The trip header uses the same id, so one confirmation shows wherever the step came from.
      toast.info(message, { id: 'history' });
    },
  };

  return actions;
}
