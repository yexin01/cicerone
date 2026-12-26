/**
 * View-time data: travel legs and verification results. They arrive in the background and are facts
 * about a journey or a stop, not edits. Each is applied by matching what it was computed *from*, so
 * the same function updates the current trip and every undo snapshot, and a result for a stop that
 * has changed meanwhile simply finds nothing to apply to.
 */

import type { VerifyResponse } from '../../../shared/api.ts';
import { haversineMeters } from '../../../shared/engine/geo.ts';
import { SMALL_HOURS_END, retimeDay, timelineStarts } from '../../../shared/engine/schedule.ts';
import { MINUTES_PER_DAY, tryParseTime } from '../../../shared/engine/time.ts';
import { pickDefaultOption } from '../../../shared/engine/transport.ts';
import type {
  Activity,
  ActivityType,
  DayPlan,
  Itinerary,
  LatLng,
  TransportOption,
  TravelLeg,
  TravelPreferences,
  TripLogistics,
} from '../../../shared/schemas.ts';
import { hopKey, isEqual, needsLeg } from './itinerary.ts';

export type TravelChoice = TransportOption['mode'];
type Stay = TripLogistics['accommodation'];

/** Coordinates further apart than this are a different place (the reducer's rule). */
const SAME_PLACE_METERS = 200;
/** Types whose time of day is part of what they are (the reducer's rule). */
const TIME_BOUND: ReadonlySet<ActivityType> = new Set<ActivityType>([
  'food',
  'nightlife',
  'transport',
  'logistics',
]);

export const choiceKey = (fromId: string, toId: string) => `${fromId}>${toId}`;

const farApart = (a: LatLng, b: LatLng) => haversineMeters(a, b) > SAME_PLACE_METERS;

const mapDays = (itinerary: Itinerary, change: (day: DayPlan) => DayPlan): Itinerary => {
  const days = itinerary.days.map(change);
  return days.every((day, i) => day === itinerary.days[i]) ? itinerary : { ...itinerary, days };
};

function withLeg(activity: Activity, leg: TravelLeg | undefined): Activity {
  const next = { ...activity };
  if (leg) next.leg = leg;
  else delete next.leg;
  // The v1 strings would contradict computed travel data.
  delete next.selectedTransport;
  delete next.transportToNext;
  return next;
}

/* ------------------------------------------------------------------ */
/* Travel legs                                                         */
/* ------------------------------------------------------------------ */

export interface LegFact {
  options: TransportOption[];
  computedAt: string;
}

export interface LegApplyOptions {
  preferences: TravelPreferences;
  /** The traveler's chosen mode per `choiceKey`. */
  choices?: Readonly<Record<string, TravelChoice>>;
  /** Activity id -> start time the traveler asked for. */
  pinned?: Readonly<Record<string, string>>;
  /** Days just edited: there, stops after the first new journey may also start earlier. */
  editedDays?: ReadonlyArray<number>;
  /** Replace legs that are already there. */
  force?: boolean;
  /** Fill in the journeys and leave every time as it is. */
  keepTimes?: boolean;
}

/**
 * The leg to store for freshly fetched options. The selected option is, in this order: the mode the
 * traveler picked (`preferredMode`, or the remembered pick for these two stops), the mode selected
 * before, the engine's default. The pick is kept even when it is not offered this time.
 */
function legFrom(
  previous: TravelLeg | undefined,
  fact: LegFact,
  choice: TravelChoice | undefined,
  preferences: TravelPreferences,
): TravelLeg | undefined {
  const preferredMode = previous?.preferredMode ?? choice;
  const before = previous?.options.find((o) => o.id === previous.selectedOptionId)?.mode;
  const offered = (mode: TravelChoice | undefined) => fact.options.find((o) => o.mode === mode);
  const selected = offered(preferredMode) ?? offered(before) ?? pickDefaultOption(fact.options, preferences);
  if (!selected) return undefined;
  return {
    options: fact.options,
    selectedOptionId: selected.id,
    computedAt: fact.computedAt,
    ...(preferredMode ? { preferredMode } : {}),
  };
}

/** Whether a time the traveler asked for is at or before where the stop sits on its day. */
function notAfter(asked: string, start: number | null | undefined): boolean {
  const minutes = tryParseTime(asked);
  if (minutes === null || start === null || start === undefined) return false;
  // "00:30" asked for a stop that runs past midnight means the night after.
  const late = start >= MINUTES_PER_DAY && minutes < SMALL_HOURS_END;
  return (late ? minutes + MINUTES_PER_DAY : minutes) <= start;
}

/**
 * Re-times a day that received travel data. Nothing up to the first new journey moves. On a day the
 * traveler just edited, later stops follow the reducer's rules; otherwise (a trip being opened)
 * stops are only ever pushed later, so reopening never rewrites the schedule.
 */
function retimeAfterLegs(day: DayPlan, first: number, options: LegApplyOptions): DayPlan {
  const edited = options.editedDays?.includes(day.dayNumber) ?? false;
  const notBefore: Record<string, string> = {};
  const fixedIds: string[] = [];
  const starts = timelineStarts(day.activities);
  day.activities.forEach((activity, i) => {
    if (i <= first || activity.type === 'logistics') fixedIds.push(activity.id);
    const asked = options.pinned?.[activity.id];
    if (!edited || TIME_BOUND.has(activity.type)) notBefore[activity.id] = activity.time;
    else if (asked !== undefined && notAfter(asked, starts[i])) notBefore[activity.id] = asked;
  });
  // Unknown journeys keep the gap they have unless the day is being rescheduled anyway.
  const next = retimeDay(day, { notBefore, fixedIds, ...(edited ? {} : { defaultTravelMinutes: 0 }) }).day;
  return {
    ...next,
    activities: next.activities.map((a, i) => (a.time === day.activities[i]?.time ? a : withoutClosed(a))),
  };
}

/** "Closed" was said of the old time. The engine recomputes every other warning, but knows no hours. */
function withoutClosed(activity: Activity): Activity {
  if (!activity.warnings?.some((w) => w.code === 'closed')) return activity;
  const next = { ...activity, warnings: activity.warnings.filter((w) => w.code !== 'closed') };
  if (next.warnings.length === 0) delete (next as Activity).warnings;
  return next;
}

export function applyLegFacts(
  itinerary: Itinerary,
  facts: ReadonlyMap<string, LegFact>,
  options: LegApplyOptions,
): Itinerary {
  return mapDays(itinerary, (day) => {
    let first = -1;
    const activities = day.activities.map((from, i) => {
      const to = day.activities[i + 1];
      const key = to ? hopKey(itinerary, from, to) : null;
      const fact = key ? facts.get(key) : undefined;
      if (!to || !fact || (!options.force && !needsLeg(from))) return from;

      const choice = options.choices?.[choiceKey(from.id, to.id)];
      const leg = legFrom(from.leg, fact, choice, options.preferences);
      if (!leg || isEqual(from.leg, leg)) return from;
      if (first === -1) first = i;
      return withLeg(from, leg);
    });
    if (first === -1) return day;
    const filled = { ...day, activities };
    return options.keepTimes ? filled : retimeAfterLegs(filled, first, options);
  });
}

/* ------------------------------------------------------------------ */
/* Verification                                                        */
/* ------------------------------------------------------------------ */

/** The journey has to be recomputed; which mode the traveler picked for it still holds. */
function withoutRoute(activity: Activity): Activity {
  const preferredMode = activity.leg?.preferredMode;
  return withLeg(activity, preferredMode ? { options: [], preferredMode } : undefined);
}

/** What a stop looked like when it was sent to be verified. */
export interface VerifiedInput {
  title: string;
  location: string;
  placeId: string | undefined;
  coordinates: LatLng | undefined;
  slot: string;
}

const slotOf = (date: string, a: Activity) => `${date}|${a.time}|${a.durationMinutes}`;

export function verifiedInputs(itinerary: Itinerary): Map<string, VerifiedInput> {
  return new Map(
    itinerary.days.flatMap((day) =>
      day.activities.map((a) => [
        a.id,
        {
          title: a.title,
          location: a.location,
          placeId: a.place?.id,
          coordinates: a.coordinates,
          slot: slotOf(day.date, a),
        },
      ]),
    ),
  );
}

const sameStop = (a: Activity, input: VerifiedInput) =>
  a.title === input.title &&
  a.location === input.location &&
  a.place?.id === input.placeId &&
  isEqual(a.coordinates, input.coordinates);

/** Where the server read or found the stay to be, if the trip still names the one that was `sent`. */
function withStayPosition(
  itinerary: Itinerary,
  { stayCoordinates, stayPlace }: Pick<VerifyResponse, 'stayCoordinates' | 'stayPlace'>,
  sent: Stay,
): Itinerary {
  const stay = itinerary.logistics.accommodation;
  const isSame = sent.place
    ? stay.place?.id === sent.place.id
    : !stay.place && stay.name === sent.name && stay.address === sent.address;
  if (!stayCoordinates || !isSame) return itinerary;
  const accommodation = { ...stay, coordinates: stayCoordinates, ...(stayPlace ? { place: stayPlace } : {}) };
  if (isEqual(stay, accommodation)) return itinerary;
  return { ...itinerary, logistics: { ...itinerary.logistics, accommodation } };
}

export function applyChecks(
  itinerary: Itinerary,
  inputs: ReadonlyMap<string, VerifiedInput>,
  result: Pick<VerifyResponse, 'checks' | 'verifiedAt' | 'stayCoordinates' | 'stayPlace'>,
  /** The accommodation that was sent, for `result.stayCoordinates`. */
  sentStay?: Stay,
): Itinerary {
  const checks = new Map(result.checks.map((c) => [c.activityId, c]));
  const next = mapDays(itinerary, (day) => {
    const moved = new Set<number>();
    let changed = false;
    const activities = day.activities.map((activity, i) => {
      const check = checks.get(activity.id);
      const input = inputs.get(activity.id);
      if (!check || !input || !sameStop(activity, input)) return activity;

      const updated: Activity = { ...activity, verification: check.verification };
      if (check.place) updated.place = check.place;
      if (check.coordinates) updated.coordinates = check.coordinates;
      if (check.googleMapsUrl) updated.googleMapsUrl = check.googleMapsUrl;
      // Warnings describe one slot: a stop retimed since keeps what it has.
      if (slotOf(day.date, activity) === input.slot) {
        if (check.warnings.length > 0) updated.warnings = check.warnings;
        else delete updated.warnings;
      }
      if (isEqual(updated, activity)) return activity;
      changed = true;
      const otherPlace = activity.place && check.place && activity.place.id !== check.place.id;
      const otherSpot =
        activity.coordinates && check.coordinates && farApart(activity.coordinates, check.coordinates);
      if (otherPlace || otherSpot) moved.add(i);
      return updated;
    });
    if (!changed) return day;
    return {
      ...day,
      // Journeys to and from a relocated stop describe the wrong place.
      activities: activities.map((a, i) => (moved.has(i) || moved.has(i + 1) ? withoutRoute(a) : a)),
    };
  });
  const stayed = sentStay ? withStayPosition(next, result, sentStay) : next;
  // Stored Google coordinates may only be dated by a run that looked up every stored place.
  if (!result.verifiedAt || stayed.verifiedAt === result.verifiedAt) return stayed;
  return { ...stayed, verifiedAt: result.verifiedAt };
}

/* ------------------------------------------------------------------ */
/* Merging two copies of a trip                                        */
/* ------------------------------------------------------------------ */

function fill(
  activity: Activity,
  date: string,
  from: { activity: Activity; date: string },
  outdatedChecks: boolean,
): Activity {
  const source = from.activity;
  if (source.title !== activity.title || source.location !== activity.location) return activity;
  if (activity.place && activity.place.id !== source.place?.id) return activity;
  if (activity.coordinates && source.coordinates && farApart(activity.coordinates, source.coordinates)) {
    return activity;
  }
  const next: Activity = { ...activity };
  if (source.place && (!next.place || next.place.provider === source.place.provider)) {
    // The stored reference may be just the id; keep the name and address we already had.
    const place = { ...source.place, ...next.place };
    if (!isEqual(place, next.place)) next.place = place;
  }
  if (!next.coordinates && source.coordinates) next.coordinates = source.coordinates;
  if (!next.googleMapsUrl && source.googleMapsUrl) next.googleMapsUrl = source.googleMapsUrl;
  // What an older check found must not come back over a newer one.
  if (outdatedChecks) return isEqual(next, activity) ? activity : next;
  if (source.verification === 'verified' && next.verification !== 'verified') {
    next.verification = 'verified';
  }
  if (slotOf(date, activity) === slotOf(from.date, source)) {
    const have = new Set(activity.warnings?.map((w) => w.code));
    const hours = (source.warnings ?? []).filter(
      (w) => (w.code === 'closed' || w.code === 'hours_unknown') && !have.has(w.code),
    );
    if (hours.length > 0) next.warnings = [...(activity.warnings ?? []), ...hours];
  }
  return isEqual(next, activity) ? activity : next;
}

/** `target` plus fields (such as route geometry) only the other copy of the same result still has. */
function completeLeg(target: TravelLeg, source: TravelLeg): TravelLeg {
  if (target.computedAt !== source.computedAt) return target;
  const options = target.options.map((option) => ({
    ...source.options.find((o) => o.id === option.id),
    ...option,
  }));
  return isEqual(options, target.options) ? target : { ...target, options };
}

/**
 * `target` with the view-time data it lacks taken from `source` where both describe the same stop or
 * journey. Used when the stored copy of a trip (which has provider content stripped, or comes from
 * another tab) replaces the one in memory.
 */
export function carryViewData(target: Itinerary, source: Itinerary): Itinerary {
  const stops = new Map(
    source.days.flatMap((d) => d.activities.map((activity) => [activity.id, { activity, date: d.date }])),
  );
  const outdatedChecks = (source.verifiedAt ?? '') < (target.verifiedAt ?? '');
  const filled = mapDays(target, (day) => {
    const activities = day.activities.map((a) => {
      const from = stops.get(a.id);
      return from ? fill(a, day.date, from, outdatedChecks) : a;
    });
    return activities.every((a, i) => a === day.activities[i]) ? day : { ...day, activities };
  });

  const legs = new Map<string, TravelLeg>();
  for (const day of source.days) {
    day.activities.forEach((from, i) => {
      const to = day.activities[i + 1];
      const key = to ? hopKey(source, from, to) : null;
      if (key && from.leg && !needsLeg(from)) legs.set(key, from.leg);
    });
  }
  const routed = mapDays(filled, (day) => {
    const activities = day.activities.map((from, i) => {
      const to = day.activities[i + 1];
      const key = to ? hopKey(filled, from, to) : null;
      const leg = key ? legs.get(key) : undefined;
      if (!leg) return from;
      if (needsLeg(from)) {
        const preferredMode = from.leg?.preferredMode;
        const picked = leg.options.find((o) => o.mode === preferredMode);
        return withLeg(from, {
          ...leg,
          ...(preferredMode ? { preferredMode } : {}),
          ...(picked ? { selectedOptionId: picked.id } : {}),
        });
      }
      const completed = completeLeg(from.leg!, leg);
      return completed === from.leg ? from : { ...from, leg: completed };
    });
    return activities.every((a, i) => a === day.activities[i]) ? day : { ...day, activities };
  });

  const verifiedAt = [routed.verifiedAt, source.verifiedAt].filter((v) => v !== undefined).sort();
  const latest = verifiedAt[verifiedAt.length - 1];
  return latest && latest !== routed.verifiedAt ? { ...routed, verifiedAt: latest } : routed;
}

/** Selects, on every journey with a remembered pick, the option of that mode. */
export function applyChoices(
  itinerary: Itinerary,
  choices: Readonly<Record<string, TravelChoice>>,
): Itinerary {
  return mapDays(itinerary, (day) => {
    const activities = day.activities.map((from, i) => {
      const to = day.activities[i + 1];
      const mode = to ? choices[choiceKey(from.id, to.id)] : undefined;
      const option = mode ? from.leg?.options.find((o) => o.mode === mode) : undefined;
      if (!option || !from.leg || from.leg.selectedOptionId === option.id) return from;
      return { ...from, leg: { ...from.leg, selectedOptionId: option.id } };
    });
    return activities.every((a, i) => a === day.activities[i]) ? day : { ...day, activities };
  });
}
