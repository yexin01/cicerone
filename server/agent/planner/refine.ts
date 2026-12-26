/**
 * Changing a stored trip on request. The model answers with edits, code applies the ones it is
 * allowed to, and only the days that changed are checked, routed and timed again.
 */
import type { RefineRequest } from '../../../shared/api.ts';
import {
  legPreferences,
  nowTimeInTimeZone,
  parseTime,
  roundUpMinutes,
  todayInTimeZone,
  tryParseTime,
  timelineStarts,
} from '../../../shared/engine/index.ts';
import { mergePreferences, paceSettings } from '../../../shared/personalization.ts';
import { knownTimeZone } from '../../../shared/storage.ts';
import type {
  Activity,
  DayPlan,
  Itinerary,
  OpeningHours,
  TravelPreferences,
} from '../../../shared/schemas.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { AppError, throwIfAborted } from '../../lib/errors.ts';
import { requireLlm } from '../../lib/llm.ts';
import type { AppDeps } from '../../types.ts';
import { createAreaFinder, storedAreas } from './areas.ts';
import { listed } from './assemble.ts';
import { runClock, tolerate } from './async.ts';
import { createLegBook, issuesOf, settle, type LegBook, type Rules } from './board.ts';
import {
  dayWindow,
  freeTimeIn,
  languageCode,
  NO_FREE_TIME,
  pinnedPlaces,
  requireRealDates,
  travelDayWindow,
  type Moment,
  travelModes,
} from './context.ts';
import { applyEdits, type AppliedEdits, type EditGuards, type VerifyStop } from './edits.ts';
import {
  closedNotes,
  dayTitle,
  forecast,
  inBrief,
  namesUnconfirmed,
  providerWarnings,
  sealItinerary,
  withTrueWords,
} from './finish.ts';
import { judge, type Unconfirmed } from './judge.ts';
import { CAPS, LIMITS, type Limits } from './limits.ts';
import { EditsSchema, type Edit } from './llmSchemas.ts';
import { askModel } from './model.ts';
import { needsNotes } from './needs.ts';
import { refinePrompt, type DayFacts } from './prompts.ts';
import { renderTrip } from './render.ts';
import { createResolver, createStopFinder, readStay, type FindStop, type Resolver } from './resolve.ts';
import { slotOf, type Slot } from './schedule.ts';
import { stageEvents, type PlanEmit } from './stages.ts';
import { namedForChangeIn } from './text.ts';

/**
 * For a trip that is under way: the clock at the destination. Whatever is asked for, what is already
 * over stays as it was.
 */
function momentOf(deps: AppDeps, { timeZone, days }: Itinerary): Moment | undefined {
  const zone = knownTimeZone(timeZone);
  const now = { date: todayInTimeZone(zone, deps.now()), time: nowTimeInTimeZone(zone, deps.now()) };
  const dates = days.map((d) => d.date);
  return zone && dates.some((d) => d <= now.date) && dates.some((d) => d >= now.date) ? now : undefined;
}

/** Stops that are over or under way. */
export function frozenStops(itinerary: Itinerary, now: Moment): Set<string> {
  const frozen = new Set<string>();
  const minutes = parseTime(now.time);
  for (const day of itinerary.days) {
    if (day.date > now.date) continue;
    const starts = timelineStarts(day.activities);
    day.activities.forEach((activity, i) => {
      if (day.date < now.date || (starts[i] ?? 0) < minutes) frozen.add(activity.id);
    });
  }
  return frozen;
}

/** Days with nothing on them that are not over. The model has to be told what they hold. */
function emptyDaysOf(
  { days, logistics }: Itinerary,
  preferences: TravelPreferences,
  now: Moment | undefined,
): DayFacts[] {
  const maxStops = paceSettings(preferences.pace).maxActivitiesPerDay;
  const numbers = days.map((day) => day.dayNumber);
  return days
    .filter((day) => day.activities.length === 0 && (!now || day.date >= now.date))
    .map((day) => {
      const window = travelDayWindow(dayWindow(preferences), logistics, day.dayNumber, numbers);
      if (day.date === now?.date) window.start = Math.max(window.start, parseTime(now.time));
      return { dayNumber: day.dayNumber, date: day.date, freeTime: freeTimeIn(window), maxStops };
    });
}

interface Checked {
  days: DayPlan[];
  logistics: Itinerary['logistics'];
  hours: Record<string, OpeningHours>;
  /** Place ids whose data was fetched in this run. */
  fresh: Set<string>;
}

/**
 * Stored trips carry no opening hours and only recent coordinates, so both are fetched again: hours
 * for the days that changed, and coordinates for every Google place in the trip.
 */
async function refreshPlaces(
  deps: AppDeps,
  resolver: Resolver,
  { days, logistics }: Itinerary,
  changed: ReadonlySet<number>,
): Promise<Checked> {
  const hours: Record<string, OpeningHours> = {};
  const fresh = new Set<string>();
  const coordinates = new Map<string, Activity['coordinates']>();
  const wanted = days.flatMap((day) =>
    day.activities.flatMap((activity) => {
      const { place } = activity;
      const needed = changed.has(day.dayNumber) || place?.provider === 'google';
      return place && needed && place.provider === deps.places.id ? [{ day, activity, id: place.id }] : [];
    }),
  );
  const asked = wanted.slice(0, CAPS.verifyActivities);
  await resolver.prefetch(asked.map(({ id }) => id));
  await mapLimit(asked, CAPS.lookupConcurrency, async ({ day, activity, id }) => {
    // a day that keeps its times only needs positions, which spares the slow hours lookup
    const level = changed.has(day.dayNumber) ? 'planning' : 'basic';
    const details = await resolver.details(id, activity.title, day.date, level);
    if (!details) return;
    fresh.add(id);
    if (details.openingHours) hours[id] = details.openingHours;
    if (details.location) coordinates.set(id, details.location);
  });
  let stay = logistics.accommodation;
  const position = await readStay(deps, resolver, stay);
  if (position && stay.place) {
    fresh.add(stay.place.id);
    stay = { ...stay, coordinates: position };
  }

  return {
    days: days.map((day) => ({
      ...day,
      activities: day.activities.map((a) => {
        const location = a.place && coordinates.get(a.place.id);
        return location ? { ...a, coordinates: location } : a;
      }),
    })),
    logistics: { ...logistics, accommodation: stay },
    hours,
    fresh,
  };
}

/**
 * `verifiedAt` dates the coordinates a stored trip may keep, so it moves only when every place in the
 * result was looked up in this run. When new Google data joins unchecked Google data it is removed,
 * so that neither is kept under the wrong date.
 */
export function stampVerification(
  result: Itinerary,
  { fresh }: { fresh: ReadonlySet<string> },
  added: ReadonlySet<string>,
  now: string,
): Itinerary {
  const stay = result.logistics.accommodation.place;
  const placed = [
    ...result.days.flatMap((d) => d.activities).map((a) => ({ place: a.place, added: added.has(a.id) })),
    ...(stay?.provider === 'google' ? [{ place: stay, added: false }] : []),
  ].filter((entry) => entry.place);
  const checked = (entry: (typeof placed)[number]) => entry.added || fresh.has(entry.place?.id ?? '');
  if (placed.length > 0 && placed.every(checked)) return { ...result, verifiedAt: now };
  const google = placed.filter((entry) => entry.place?.provider === 'google');
  if (google.some((entry) => entry.added) && !google.every(checked)) {
    const next = { ...result };
    delete next.verifiedAt;
    return next;
  }
  return result;
}

/**
 * How many places are tried in one run, each counted by the square of the stops on its day, as that is
 * how long it takes to time the day: a third of a second, and more than a real trip needs.
 */
const SEATING_WORK = 120_000;

/**
 * Tries the other places in the day, the nearest first, for a new stop that is closed where it landed,
 * and for a meal that the changes pushed out of its hours: it goes ahead of what they did not name.
 */
function seatStops(
  day: DayPlan,
  { added, notes }: AppliedEdits,
  rules: Rules,
  legs: LegBook,
  work: { left: number },
): DayPlan {
  const weight = (d: DayPlan) => issuesOf(d, rules).reduce((sum, i) => sum + i.weight, 0);
  let best = settle(day, rules, legs);
  for (const stop of day.activities) {
    const issues = issuesOf(best, rules).filter((i) => i.id === stop.id);
    const isNew = added.has(stop.id);
    if (!issues.some((i) => isNew || i.kind === 'mealtime')) continue;
    const at = best.activities.findIndex((a) => a.id === stop.id);
    const rest = best.activities.filter((a) => a.id !== stop.id);
    const first = isNew ? 0 : rest.slice(0, at).findLastIndex((a) => notes.has(a.id)) + 1;
    const places = Array.from({ length: rest.length + 1 }, (_, i) => i)
      .filter((i) => i >= first && i !== at)
      .sort((a, b) => Math.abs(a - at) - Math.abs(b - at));
    for (const place of places) {
      work.left -= day.activities.length ** 2;
      if (work.left < 0) return best;
      const activities = [...rest.slice(0, place), stop, ...rest.slice(place)];
      const candidate = settle({ ...best, activities }, rules, legs);
      if (weight(candidate) < weight(best)) best = candidate;
    }
  }
  return best;
}

/**
 * The stored day that this one goes by: itself, or the one it was swapped with, when most of that day's
 * stops are here now and make up most of this one.
 */
function writtenDay(day: DayPlan, stored: readonly DayPlan[]): DayPlan {
  const here = new Set(day.activities.map((a) => a.id));
  const isIt = ({ activities }: DayPlan) =>
    2 * activities.filter((a) => here.has(a.id)).length > Math.max(here.size, activities.length);
  return stored.find(isIt) ?? stored.find((d) => d.dayNumber === day.dayNumber) ?? day;
}

/** The changed trip under headings that are still true. */
function withItsWords(changed: Itinerary, stored: readonly DayPlan[]): Itinerary {
  const days = changed.days.map((day) => {
    const { title, summary, city, activities } = writtenDay(day, stored);
    return withTrueWords(
      { ...day, title, summary, city },
      {
        then: activities.map((a) => a.title),
        now: [day],
        title: dayTitle(day.dayNumber, city ?? changed.destination),
      },
    );
  });
  return { ...changed, days };
}

export async function refineTrip(
  deps: AppDeps,
  req: RefineRequest,
  emit: PlanEmit,
  signal: AbortSignal,
  limits: Limits = LIMITS,
): Promise<void> {
  const llm = requireLlm(deps);
  const within = runClock(limits.runMs);
  const original = req.itinerary;
  requireRealDates(original.days.map((d) => d.date));
  // re-timing a day takes time by the square of its stops, and each leg of it is billed
  const stops = original.days.map((d) => d.activities.length);
  if (stops.some((n) => n > CAPS.dayStops) || stops.reduce((a, b) => a + b, 0) > CAPS.tripStops) {
    throw new AppError(
      'too_large',
      `This trip has too many stops to change this way: at most ${CAPS.dayStops} on a day and ${CAPS.tripStops} in all.`,
    );
  }
  if (req.dayNumber !== undefined && !original.days.some((d) => d.dayNumber === req.dayNumber)) {
    throw new AppError('bad_request', 'That day is not part of the trip.');
  }
  const { stage, skip, progress, waiting } = stageEvents(emit, signal);
  const preferences = mergePreferences(req.profile?.preferences, original.preferences);
  const lang = languageCode(preferences);
  const now = momentOf(deps, original);
  const { dayNumber } = req;
  const frozen = now ? frozenStops(original, now) : new Set<string>();
  const nowIso = deps.now().toISOString();
  const lookups = {
    limits,
    signal,
    languageCode: lang,
    left: () => within(Infinity, limits.afterVerifyMs),
  };
  const resolver = createResolver(deps, lookups);

  const empty = emptyDaysOf(original, preferences, now).filter((day) =>
    dayNumber === undefined ? day.freeTime !== NO_FREE_TIME : day.dayNumber === dayNumber,
  );
  /** As many as one answer can fill. */
  const toFill = empty.slice(0, Math.floor(CAPS.edits / paceSettings(preferences.pace).maxActivitiesPerDay));

  const isNamed = namedForChangeIn(req.instruction);
  const named = new Set(
    original.days
      .flatMap((d) => d.activities)
      .filter((a) => isNamed(a.title))
      .map((a) => a.id),
  );

  const ask = (refused?: string[]) => {
    const { system, prompt } = refinePrompt({
      trip: renderTrip(original, new Set(), frozen),
      instruction: req.instruction,
      dayNumber,
      now,
      emptyDays: toFill,
      refused,
      profile: req.profile,
      preferences,
    });
    return waiting('Still working on your request', limits.progressEveryMs, async () => {
      const { object } = await askModel(
        llm,
        { tier: 'smart', thinking: 'low', purpose: 'planner.refine', schema: EditsSchema, system, prompt },
        within(limits.editMs, limits.afterDraftMs),
        signal,
      );
      return object.edits;
    });
  };

  const edits: Edit[] = await stage('draft', 'Working out what to change', () => ask());

  const areas = storedAreas(createAreaFinder(deps, lookups), original);
  const pinned = pinnedPlaces(original.wishlist, deps.places.id);
  const finders = new Map<number, Promise<FindStop>>();
  const finderFor = async (day: DayPlan) =>
    createStopFinder(resolver, {
      destination: original.destination,
      home: await areas.areaOf(day),
      locateTown: areas.locateTown,
      pinned,
    });
  const verify: VerifyStop = async (proposal, day) => {
    const finder = finders.get(day.dayNumber) ?? finderFor(day);
    finders.set(day.dayNumber, finder);
    return (await finder)(proposal, { city: day.city ?? '', date: day.date });
  };
  const guards: EditGuards = {
    dayNumber,
    named,
    keep: new Set(),
    frozen,
    now,
    preferences,
    askedFor: isNamed,
  };
  const apply = (list: Edit[]) => applyEdits(original, list, { guards, verify, signal, nowIso });

  const applied: AppliedEdits = await stage('verify', 'Checking the new stops', async () => {
    const first = await apply(edits);
    if (first.changedDays.size > 0 || first.rejected.length === 0) return first;
    if (within(limits.editMs, limits.afterDraftMs) < limits.leastModelMs) return first;
    await progress('Looking for another way to do that');
    let second = first;
    try {
      second = await apply(await ask(first.rejected));
    } catch {
      // the first answer's refusals are still worth reporting
      throwIfAborted(signal);
    }
    return second.changedDays.size > 0 ? second : first;
  });

  const changed = applied.changedDays;
  if (changed.size === 0) {
    await skip('routes', 'Nothing to route again');
    await emit({
      type: 'result',
      itinerary: original,
      changeSummary: inBrief(['No changes were made.'], applied.rejected),
    });
    return;
  }

  const legs = createLegBook(
    deps,
    {
      modes: travelModes(preferences),
      preferences: legPreferences(preferences, original.logistics?.arrival.type),
      currency: original.currency,
      travelers: original.travelers,
      timeZone: knownTimeZone(original.timeZone),
      languageCode: lang,
    },
    { limits, signal, left: () => within(Infinity, limits.finishMs) },
  );

  const edited = withItsWords(applied.itinerary, original.days);
  const checked = await stage('research', 'Checking opening hours for the changed days', () =>
    refreshPlaces(deps, resolver, edited, changed),
  );
  const rules = refineRules(original, checked, applied, preferences, { frozen, now });

  const seating = { left: SEATING_WORK };
  const days = await stage('schedule', 'Re-timing the changed days', () =>
    checked.days.map((day) =>
      changed.has(day.dayNumber) ? seatStops(day, applied, rules, legs, seating) : day,
    ),
  );

  const routed = await stage('routes', 'Updating travel times', () =>
    mapLimit(
      days,
      2,
      async (day) => (changed.has(day.dayNumber) ? settle(await legs.route(day), rules, legs) : day),
      signal,
    ),
  );

  const finished = await stage('finalize', 'Saving the changes', async () => {
    const unconfirmed: ReadonlyMap<string, Unconfirmed> = applied.unconfirmed;
    const judged = judge(
      { ...edited, logistics: checked.logistics, days: routed, updatedAt: nowIso },
      {
        hours: checked.hours,
        preferences,
        unconfirmed,
        weather: await tolerate(
          (s) => forecast(deps, { days: routed, center: original.center }, limits.researchMs, s, changed),
          undefined,
          within(limits.finishMs),
          signal,
        ),
        days: changed,
      },
    );
    const added = new Set([...applied.added].filter((id) => !unconfirmed.has(id)));
    return {
      itinerary: sealItinerary(stampVerification(judged.itinerary, checked, added, nowIso)),
      warnings: judged.tripWarnings,
    };
  });

  const news = finished.itinerary.days.flatMap((d) => d.activities).filter((a) => applied.added.has(a.id));
  const needs = needsNotes(
    preferences,
    news,
    ({ place }) => (place ? applied.details.get(place.id) : undefined),
    'new stop',
  );
  const closed = closedNotes(finished.itinerary.days, ({ id }) => applied.notes.has(id));
  const filled = toFill.every(({ dayNumber: n }) => changed.has(n));
  const later = filled ? empty.slice(toFill.length).map(({ dayNumber: n }) => `day ${n}`) : [];
  const more = later.length > 0 ? [`Not planned yet: ${listed(later, 5)}. Ask again for the rest.`] : [];
  await emit({
    type: 'result',
    itinerary: finished.itinerary,
    changeSummary: inBrief([...more, ...applied.notes.values()], [...applied.rejected, ...closed, ...needs]),
    warnings: [
      ...finished.warnings,
      ...providerWarnings(
        resolver.failures(),
        legs.estimated(),
        namesUnconfirmed(deps.places.content, finished.itinerary),
      ),
    ],
  });
}

function refineRules(
  original: Itinerary,
  checked: Checked,
  applied: AppliedEdits,
  preferences: ReturnType<typeof mergePreferences>,
  { frozen, now }: { frozen: ReadonlySet<string>; now?: Moment },
): Rules {
  const base = dayWindow(preferences);
  const numbers = original.days.map((d) => d.dayNumber);
  const slots = new Map<string, Slot>();
  const holds = new Map<string, number>();
  for (const activity of checked.days.flatMap((d) => d.activities)) {
    const time = tryParseTime(activity.time) ?? undefined;
    slots.set(activity.id, slotOf(activity, time));
    // an edit keeps the rest of the plan where it was
    if (time !== undefined) holds.set(activity.id, time);
  }
  const pace = paceSettings(preferences.pace);
  return {
    windowFor: (day) => {
      const window = travelDayWindow(base, original.logistics, day.dayNumber, numbers);
      if (day.date !== now?.date) {
        // the traveler may have planned earlier or later than the usual day
        const starts = timelineStarts(day.activities).flatMap((s) => s ?? []);
        return { ...window, start: Math.min(window.start, ...starts) };
      }
      return { ...window, start: Math.max(window.start, roundUpMinutes(parseTime(now.time), 5)) };
    },
    hours: (activity) => (activity.place ? checked.hours[activity.place.id] : undefined),
    slots,
    holds,
    strict: true,
    buffer: pace.bufferMinutes,
    maxStops: Number.MAX_SAFE_INTEGER,
    frozen: new Set(frozen),
    keep: new Set(applied.added),
  };
}
