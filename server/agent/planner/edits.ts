/**
 * A model's edits, turned into engine operations. Code decides what may change: locks, must-visits,
 * the traveler's own entries, the day in scope and the hours already past. New stops are checked
 * against real places before they are applied, and no model text reaches a field a provider owns.
 */
import {
  applyOps,
  formatTime,
  normalizeTime,
  parseTime,
  roundUpMinutes,
  timelineStarts,
} from '../../../shared/engine/index.ts';
import type { ItineraryOp, NewActivity } from '../../../shared/ops.ts';
import type {
  Activity,
  DayPlan,
  Itinerary,
  PlaceDetails,
  PlaceRef,
  TravelPreferences,
} from '../../../shared/schemas.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { STRUCTURAL } from './board.ts';
import { CAPS } from './limits.ts';
import type { Edit } from './llmSchemas.ts';
import { unsuitable } from './needs.ts';
import type { Resolution } from './resolve.ts';
import { onTimeline } from './schedule.ts';
import { proposedActivity, toProposal, withPlace, type Proposal } from './stops.ts';
import { cleanName, isPlaceholderName, samePlaceName } from './text.ts';
import type { Unconfirmed } from './judge.ts';

export interface EditGuards {
  /** Only this day may change. */
  dayNumber?: number;
  /** Stops the traveler named, so that a lock or must-visit flag does not hold them. */
  named: ReadonlySet<string>;
  /** Stops that may not be removed or replaced: must-visits. */
  keep: ReadonlySet<string>;
  /** Stops already over or under way. */
  frozen: ReadonlySet<string>;
  /** When replanning: nothing is scheduled before this moment. */
  now?: { date: string; time: string };
  /** No new stop goes against what the traveler needs, unless they asked for that very place. */
  preferences: TravelPreferences;
  askedFor?: (name: string) => boolean;
}

export type VerifyStop = (proposal: Proposal, day: DayPlan) => Promise<Resolution>;

export interface AppliedEdits {
  itinerary: Itinerary;
  changedDays: Set<number>;
  /** New or replaced stops that could not be confirmed. */
  unconfirmed: Map<string, Unconfirmed>;
  /** Ids of new or replaced stops. */
  added: Set<string>;
  /** What is known about their places, by the id of the place. */
  details: Map<string, PlaceDetails>;
  /** What happened to each stop, by its id, in our own words. */
  notes: Map<string, string>;
  rejected: string[];
}

interface Planned {
  /** The stop it is about. */
  id: string;
  /** For the trip as the edits before this one left it: a position counts the stops that are there. */
  ops: (trip: Itinerary) => ItineraryOp[];
  /** Verified data to attach once the operation has been applied. */
  attach?: { proposal: Proposal; resolution: Resolution };
  note: string;
}

const placeKey = ({ provider, id }: Pick<PlaceRef, 'provider' | 'id'>) => `${provider}:${id}`;

interface Located {
  day: DayPlan;
  activity: Activity;
}

const locate = (itinerary: Itinerary, id: string): Located | undefined => {
  for (const day of itinerary.days) {
    const activity = day.activities.find((a) => a.id === id);
    if (activity) return { day, activity };
  }
  return undefined;
};

/** Where a stop starting at `time` belongs; a day may run past midnight, so not by the clock string. */
function timeIndex(
  itinerary: Itinerary,
  dayNumber: number,
  time: string,
  type: Activity['type'],
  skip?: string,
): number {
  const day = itinerary.days.find((d) => d.dayNumber === dayNumber);
  const others = (day?.activities ?? []).filter((a) => a.id !== skip);
  const minutes = onTimeline(type, parseTime(time));
  const later = timelineStarts(others).findIndex((start) => (start ?? 0) > minutes);
  return later === -1 ? others.length : later;
}

/** Taking a stop out and adding it again is moving it: it keeps its place, its price and any notes. */
function readAsMoves(itinerary: Itinerary, edits: readonly Edit[]): Edit[] {
  const read: (Edit | undefined)[] = [...edits];
  edits.forEach((add, i) => {
    const name = add.action === 'add' && cleanName(add.stop?.name);
    if (!name) return;
    const at = read.findIndex((e) => {
      const stop = e?.action === 'remove' && e.activityId ? locate(itinerary, e.activityId) : undefined;
      return stop !== undefined && samePlaceName(name, stop.activity.title);
    });
    const removal = read[at];
    if (!removal) return;
    const startTime = add.startTime ?? add.stop?.startTime ?? null;
    read[i] = { ...add, action: 'move', activityId: removal.activityId, startTime, stop: null };
    read[at] = undefined;
  });
  return read.filter((e) => e !== undefined);
}

/**
 * Why this stop may not be touched in this way, or `undefined` when it may. A must-visit is never
 * removed or replaced by the model, though it may be moved; naming a stop lifts its lock.
 */
function refusal(activity: Activity, action: Edit['action'], guards: EditGuards): string | undefined {
  const { title, id } = activity;
  const destroys = action === 'remove' || action === 'replace';
  if (guards.frozen.has(id)) return `${title} is already over or under way, so it stays.`;
  if (activity.type === 'blocked') return `${title} is a blocked time, so it stays.`;
  if (destroys && (activity.isMandatory || guards.keep.has(id))) {
    return `${title} is a must-see you asked for, so it stays. You can remove it yourself in the plan.`;
  }
  if (guards.named.has(id)) return undefined;
  if (activity.isLocked) return `${title} is locked, so it was left as it is.`;
  if (destroys && (STRUCTURAL.has(activity.type) || activity.type === 'custom')) {
    return `${title} is your own entry, so it stays.`;
  }
  return undefined;
}

function newActivity(proposal: Proposal, time: string, city: string, itinerary: Itinerary): NewActivity {
  const start = parseTime(time);
  const draft = proposedActivity({ ...proposal, start }, 'draft', city, start, {
    travelers: itinerary.travelers ?? 1,
    currency: itinerary.currency,
  });
  return {
    title: draft.title,
    description: draft.description,
    location: city,
    type: draft.type,
    time,
    durationMinutes: draft.durationMinutes,
    estimatedCost: draft.estimatedCost,
    priceDetail: draft.priceDetail,
    tags: draft.tags,
    why: draft.why,
    tips: draft.tips,
  };
}

export interface EditOptions {
  guards: EditGuards;
  verify: VerifyStop;
  signal: AbortSignal;
  nowIso: string;
}

export async function applyEdits(
  itinerary: Itinerary,
  edits: readonly Edit[],
  { guards, verify, signal, nowIso }: EditOptions,
): Promise<AppliedEdits> {
  const rejected: string[] = [];
  const stops = itinerary.days.flatMap((d) => d.activities);
  const ids = new Set(stops.map((a) => a.id));
  const touched = new Set<string>();
  /** What is in the trip, to keep a stop from being added twice, under its own name or another. */
  const titles = new Map(stops.map((a) => [a.id, a.title]));
  const places = new Map(stops.map((a) => [a.id, a.place && placeKey(a.place)]));
  let counter = 0;
  const freshId = () => {
    do counter++;
    while (ids.has(`act-new-${counter}`));
    ids.add(`act-new-${counter}`);
    return `act-new-${counter}`;
  };

  const inScope = (day: DayPlan) => guards.dayNumber === undefined || day.dayNumber === guards.dayNumber;
  const past = (day: DayPlan) => Boolean(guards.now && day.date < guards.now.date);
  /** A time on the day that is not already over; a bar at 00:30 is still to come at nine. */
  const timeOn = (day: DayPlan, type: Activity['type'], wanted: string | null, fallback: string) => {
    const time = (wanted && normalizeTime(wanted)) || fallback;
    if (!guards.now || day.date !== guards.now.date) return time;
    const now = parseTime(guards.now.time);
    if (onTimeline(type, parseTime(time)) >= now) return time;
    return formatTime(Math.min(23 * 60 + 55, roundUpMinutes(now, 5)));
  };
  /** Marks a time as the traveler's own when it is the one that was asked for. */
  const asChosen = ({ hourAsked, startTime, stop }: Edit, time: string) =>
    hourAsked && normalizeTime(startTime ?? stop?.startTime ?? '') === time ? { timeChosen: true } : {};
  /** Why this edit may not touch the stop, or `undefined` when it may. */
  const against = ({ activity, day }: Located, action: Edit['action']): string | undefined => {
    return inScope(day)
      ? refusal(activity, action, guards)
      : `Only day ${guards.dayNumber} was open to changes.`;
  };

  const list = readAsMoves(itinerary, edits.slice(0, CAPS.edits));
  // a stop that is about to be taken out does not stand in the way of a new one
  for (const { action, activityId } of list) {
    const found = action === 'remove' && activityId ? locate(itinerary, activityId) : undefined;
    if (!found || against(found, 'remove')) continue;
    titles.delete(found.activity.id);
    places.delete(found.activity.id);
  }

  async function plan(edit: Edit): Promise<Planned | string | undefined> {
    const found = edit.activityId ? locate(itinerary, edit.activityId) : undefined;
    const target = itinerary.days.find((d) => d.dayNumber === edit.dayNumber);

    if (edit.action !== 'add') {
      if (!found) return 'One of the changes was for a stop that is not in the trip.';
      const { activity, day } = found;
      const reason = against(found, edit.action);
      if (reason) return reason;
      if (touched.has(activity.id)) return undefined;
      touched.add(activity.id);

      if (edit.action === 'remove') {
        return {
          id: activity.id,
          ops: () => [{ op: 'remove_activity', activityId: activity.id }],
          note: `Removed ${activity.title} from day ${day.dayNumber}.`,
        };
      }
      if (edit.action === 'retime') {
        const time = timeOn(day, activity.type, edit.startTime, activity.time);
        const length = edit.durationMinutes;
        const durationMinutes =
          typeof length === 'number' && Number.isFinite(length)
            ? Math.min(720, Math.max(15, Math.round(length)))
            : activity.durationMinutes;
        if (time === activity.time && durationMinutes === activity.durationMinutes) return undefined;
        return {
          id: activity.id,
          ops: () => [
            {
              op: 'update_activity',
              activityId: activity.id,
              patch: { time, durationMinutes, ...asChosen(edit, time) },
            },
          ],
          note: `Changed the timing of ${activity.title} on day ${day.dayNumber}.`,
        };
      }
      if (edit.action === 'move') {
        if (!target && (edit.dayNumber ?? 0) > 0) return `This trip has no day ${edit.dayNumber}.`;
        const to = target ?? day;
        if (!inScope(to)) return `Only day ${guards.dayNumber} was open to changes.`;
        if (past(to)) return `Day ${to.dayNumber} is over.`;
        const time = timeOn(to, activity.type, edit.startTime, activity.time);
        if (to === day && time === activity.time) return undefined;
        return {
          id: activity.id,
          ops: (trip) => [
            {
              op: 'move_activity',
              activityId: activity.id,
              toDayNumber: to.dayNumber,
              toIndex: timeIndex(trip, to.dayNumber, time, activity.type, activity.id),
            },
            {
              op: 'update_activity',
              activityId: activity.id,
              patch: { time, ...asChosen(edit, time) },
            },
          ],
          note:
            to === day
              ? `Moved ${activity.title} to another time on day ${day.dayNumber}.`
              : `Moved ${activity.title} from day ${day.dayNumber} to day ${to.dayNumber}.`,
        };
      }
    }

    const day =
      edit.action === 'add'
        ? (target ?? itinerary.days.find((d) => d.dayNumber === guards.dayNumber))
        : found?.day;
    const name = cleanName(edit.stop?.name);
    if (!edit.stop || !name) return undefined;
    if (!day) return `It is not clear which day ${name} should go on.`;
    if (!inScope(day)) return `Only day ${guards.dayNumber} was open to changes.`;
    if (past(day)) return `Day ${day.dayNumber} is over.`;
    const city = day.city ?? itinerary.destination;
    const proposal = toProposal(edit.stop, city);
    if (!proposal) return undefined;
    const replaced = edit.action === 'replace' ? found?.activity : undefined;
    const taken = [...titles].some(
      ([id, title]) => id !== replaced?.id && samePlaceName(proposal.name, title),
    );
    if (taken) return `${proposal.name} is already in the trip.`;

    const resolution = await verify(proposal, day);
    if (resolution.status === 'closed_permanently') return `${proposal.name} has closed for good.`;
    if (resolution.status === 'elsewhere') return `${proposal.name} is not in ${city}.`;
    if (resolution.status === 'not_found' && !resolution.at && isPlaceholderName(proposal.name, city)) {
      return `"${proposal.name}" is not a specific place.`;
    }
    const place = resolution.status === 'matched' ? placeKey(resolution.place) : undefined;
    const twin = place && [...places].find(([id, key]) => id !== replaced?.id && key === place)?.[0];
    if (twin) return `${proposal.name} is already in the trip as ${titles.get(twin)}.`;
    const flaw =
      resolution.status === 'matched'
        ? unsuitable(guards.preferences, proposal.type, resolution.details)
        : undefined;
    if (flaw && !guards.askedFor?.(proposal.name)) return `${proposal.name} was left out: ${flaw}.`;
    const caution = flaw ? ` Check it before you go: ${flaw}.` : '';
    const id = replaced?.id ?? freshId();
    titles.set(id, proposal.name);
    places.set(id, place);
    const time = timeOn(
      day,
      proposal.type,
      edit.startTime ?? edit.stop.startTime,
      replaced?.time ?? (proposal.start !== undefined ? formatTime(proposal.start) : '12:00'),
    );
    const activity = { ...newActivity(proposal, time, city, itinerary), ...asChosen(edit, time) };
    return replaced
      ? {
          id,
          ops: () => [{ op: 'replace_activity', activityId: id, activity }],
          attach: { proposal, resolution },
          note: `Swapped ${replaced.title} for ${proposal.name} on day ${day.dayNumber}.${caution}`,
        }
      : {
          id,
          ops: (trip) => [
            {
              op: 'add_activity',
              dayNumber: day.dayNumber,
              activityId: id,
              index: timeIndex(trip, day.dayNumber, time, activity.type),
              activity,
            },
          ],
          attach: { proposal, resolution },
          note: `Added ${proposal.name} to day ${day.dayNumber}.${caution}`,
        };
  }

  // one after the other: whether a stop is already in the trip depends on the edits before it
  const planned = await mapLimit(list, 1, plan, signal);

  // named stops are unlocked for this run only; the reducer still guards every other lock
  const unlocked: Itinerary = {
    ...itinerary,
    days: itinerary.days.map((day) => ({
      ...day,
      activities: day.activities.map((a) => (guards.named.has(a.id) ? { ...a, isLocked: false } : a)),
    })),
  };

  let next = unlocked;
  const changedDays = new Set<number>();
  const unconfirmed = new Map<string, Unconfirmed>();
  const added = new Set<string>();
  const details = new Map<string, PlaceDetails>();
  const notes = new Map<string, string>();

  for (const item of planned) {
    if (item === undefined) continue;
    if (typeof item === 'string') {
      rejected.push(item);
      continue;
    }
    const result = applyOps(next, item.ops(next), { respectLocks: true, retime: false, now: nowIso });
    if (result.errors.length > 0) {
      rejected.push(...result.errors.map((e) => e.message));
      continue;
    }
    next = result.itinerary;
    result.changedDayNumbers.forEach((n) => changedDays.add(n));
    notes.set(item.id, item.note);
    if (item.attach) {
      const { id } = item;
      const { proposal, resolution } = item.attach;
      added.add(id);
      if (resolution.status === 'matched' && resolution.details) {
        details.set(resolution.place.id, resolution.details);
      }
      if (resolution.status !== 'matched') {
        unconfirmed.set(id, resolution.status === 'failed' ? 'failed' : 'not_found');
      } else if (resolution.confidence === 'ambiguous') unconfirmed.set(id, 'ambiguous');
      next = decorate(next, id, proposal, resolution);
    }
  }

  if (edits.length > CAPS.edits) {
    rejected.push(`Only the first ${CAPS.edits} changes were made. Ask again for the rest.`);
  }

  // a named stop that survived in place keeps its lock
  const original = new Map(itinerary.days.flatMap((d) => d.activities.map((a) => [a.id, a])));
  next = {
    ...next,
    days: next.days.map((day) => ({
      ...day,
      activities: day.activities.map((a) => {
        const before = original.get(a.id);
        return guards.named.has(a.id) && before?.isLocked && !added.has(a.id) ? { ...a, isLocked: true } : a;
      }),
    })),
  };

  return {
    itinerary: next,
    changedDays,
    unconfirmed,
    added,
    details,
    notes,
    rejected: [...new Set(rejected)],
  };
}

function decorate(itinerary: Itinerary, id: string, proposal: Proposal, resolution: Resolution): Itinerary {
  return {
    ...itinerary,
    days: itinerary.days.map((day) => ({
      ...day,
      activities: day.activities.map((activity) => {
        if (activity.id !== id) return activity;
        const base: Activity = {
          ...activity,
          isLocked: false,
          verification: 'unverified',
          ...(proposal.mustBook ? { bookingRequired: true } : {}),
        };
        delete base.warnings;
        if (resolution.status === 'matched') return withPlace(base, resolution);
        return 'at' in resolution && resolution.at ? { ...base, coordinates: resolution.at } : base;
      }),
    })),
  };
}
