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
import { clip } from '../../lib/prompt.ts';
import type { AppDeps } from '../../types.ts';
import { createAreaFinder, storedAreas } from './areas.ts';
import { runClock, tolerate } from './async.ts';
import {
  createLegBook,
  issuesOf,
  repairDays,
  repairNotes,
  settle,
  type LegBook,
  type Rules,
} from './board.ts';
import {
  dayWindow,
  freeTimeIn,
  languageCode,
  requireRealDates,
  travelDayWindow,
  travelModes,
} from './context.ts';
import { applyEdits, type AppliedEdits, type VerifyStop } from './edits.ts';
import {
  dayTitle,
  forecast,
  namesUnconfirmed,
  providerWarnings,
  sealItinerary,
  withTrueWords,
} from './finish.ts';
import { judge, type Unconfirmed } from './judge.ts';
import { CAPS, LIMITS, type Limits } from './limits.ts';
import { EditsSchema, type Edit } from './llmSchemas.ts';
import { askModel } from './model.ts';
import { refinePrompt, type DayFacts } from './prompts.ts';
import { renderTrip } from './render.ts';
import { createResolver, createStopFinder, readStay, type FindStop, type Resolver } from './resolve.ts';
import { fileStop, type Slot } from './schedule.ts';
import { stageEvents, type PlanEmit } from './stages.ts';
import { namedForChangeIn } from './text.ts';

interface Moment {
  date: string;
  time: string;
}

/**
 * For a trip that is under way: the client's moment, else the clock at the destination. Whatever is
 * asked for, what is already over stays as it was.
 */
function momentOf(deps: AppDeps, req: RefineRequest): Moment | undefined {
  if (req.now) return { date: req.now.date, time: req.now.time };
  const zone = knownTimeZone(req.itinerary.timeZone);
  const now = { date: todayInTimeZone(zone, deps.now()), time: nowTimeInTimeZone(zone, deps.now()) };
  if (req.mode === 'replan_from_now') return now;
  const dates = req.itinerary.days.map((d) => d.date);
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

/** Days with nothing on them, as many as one answer can fill. The model has to be told what they hold. */
function emptyDaysOf(
  { days, logistics }: Itinerary,
  preferences: TravelPreferences,
  { dayNumber, now }: { dayNumber?: number; now?: Moment },
): DayFacts[] {
  const maxStops = paceSettings(preferences.pace).maxActivitiesPerDay;
  const numbers = days.map((day) => day.dayNumber);
  return days
    .filter((day) => day.activities.length === 0 && (dayNumber === undefined || day.dayNumber === dayNumber))
    .filter((day) => !now || day.date >= now.date)
    .slice(0, Math.floor(CAPS.edits / maxStops))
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

/** Tries each place in the day for a newly added stop that is closed where it landed. */
function seatNewStops(day: DayPlan, added: ReadonlySet<string>, rules: Rules, legs: LegBook): DayPlan {
  const weight = (d: DayPlan) => issuesOf(d, rules).reduce((sum, i) => sum + i.weight, 0);
  let best = settle(day, rules, legs);
  for (const stop of day.activities.filter((a) => added.has(a.id))) {
    if (!issuesOf(best, rules).some((i) => i.id === stop.id)) continue;
    const rest = best.activities.filter((a) => a.id !== stop.id);
    for (let at = 0; at <= rest.length; at++) {
      const activities = [...rest.slice(0, at), stop, ...rest.slice(at)];
      const candidate = settle({ ...best, activities }, rules, legs);
      if (weight(candidate) < weight(best)) best = candidate;
    }
  }
  return best;
}

/** When time runs short, visits get shorter before any of them is dropped. */
function shorten(day: DayPlan, rules: Rules, legs: LegBook): { day: DayPlan; shortened: string[] } {
  if (!issuesOf(day, rules).some((i) => i.kind === 'late')) return { day, shortened: [] };
  const shortened: string[] = [];
  const activities = day.activities.map((a) => {
    const free = !rules.frozen.has(a.id) && !a.isLocked && a.type !== 'blocked' && a.type !== 'food';
    const durationMinutes = Math.max(30, Math.round((a.durationMinutes * 0.75) / 5) * 5);
    if (!free || durationMinutes >= a.durationMinutes) return a;
    shortened.push(a.title);
    return { ...a, durationMinutes };
  });
  return { day: settle({ ...day, activities }, rules, legs), shortened };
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
  requireRealDates([...original.days.map((d) => d.date), ...(req.now ? [req.now.date] : [])]);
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
  const now = momentOf(deps, req);
  const replan = req.mode === 'replan_from_now';
  /** The day whose remaining hours are planned anew. */
  const today = replan ? original.days.find((d) => d.date === now?.date) : undefined;
  const dayNumber = req.dayNumber ?? today?.dayNumber;
  const frozen = now ? frozenStops(original, now) : new Set<string>();
  const nowIso = deps.now().toISOString();
  const lookups = {
    limits,
    signal,
    languageCode: lang,
    left: () => within(Infinity, limits.afterVerifyMs),
  };
  const resolver = createResolver(deps, lookups);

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
      replan,
      emptyDays: emptyDaysOf(original, preferences, { dayNumber, now }),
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

  const notes: string[] = [];
  const edits: Edit[] = await stage('draft', 'Working out what to change', async () => {
    if (!replan) return ask();
    // replanning can still fit the day into the time left without a model
    try {
      return await ask();
    } catch {
      throwIfAborted(signal);
      notes.push('The assistant did not answer, so the day was only re-timed.');
      return [];
    }
  });

  const areas = storedAreas(createAreaFinder(deps, lookups), original);
  const finders = new Map<number, Promise<FindStop>>();
  const finderFor = async (day: DayPlan) =>
    createStopFinder(resolver, {
      destination: original.destination,
      home: await areas.areaOf(day),
      locateTown: areas.locateTown,
    });
  const verify: VerifyStop = async (proposal, day) => {
    const finder = finders.get(day.dayNumber) ?? finderFor(day);
    finders.set(day.dayNumber, finder);
    return (await finder)(proposal, { city: day.city ?? '', date: day.date });
  };
  const guards = { dayNumber, named, keep: new Set<string>(), frozen, now };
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

  const changed = new Set(applied.changedDays);
  // replanning re-times today even when the model proposed nothing
  if (today) changed.add(today.dayNumber);

  if (changed.size === 0) {
    await skip('routes', 'Nothing to route again');
    await emit({
      type: 'result',
      itinerary: original,
      changeSummary: clip(['No changes were made.', ...applied.rejected].join(' '), 1200),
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

  const checked = await stage('research', 'Checking opening hours for the changed days', () =>
    refreshPlaces(deps, resolver, applied.itinerary, changed),
  );
  const rules = refineRules(original, checked, applied, preferences, { frozen, now, replan });

  const days = await stage('schedule', 'Re-timing the changed days', () =>
    checked.days.map((day) => {
      if (!changed.has(day.dayNumber)) return day;
      if (day.dayNumber === today?.dayNumber) {
        const short = shorten(settle(day, rules, legs), rules, legs);
        const fitted = repairDays([short.day], rules, legs);
        const kept = new Set(fitted[0]?.activities.map((a) => a.title));
        const still = short.shortened.filter((title) => kept.has(title));
        if (still.length > 0) notes.push(`Shortened ${still.join(', ')} to fit the time left.`);
        notes.push(...repairNotes([short.day], fitted, rules).values());
        return fitted[0] ?? day;
      }
      return seatNewStops(day, applied.added, rules, legs);
    }),
  );

  const routed = await stage('routes', 'Updating travel times', () =>
    mapLimit(
      days,
      2,
      async (day) => (changed.has(day.dayNumber) ? settle(await legs.route(day), rules, legs) : day),
      signal,
    ),
  );

  const told = routed.map((day, i) =>
    withTrueWords(day, {
      then: original.days[i]?.activities.map((a) => a.title) ?? [],
      now: [day],
      title: dayTitle(day.dayNumber, day.city ?? original.destination),
    }),
  );

  const finished = await stage('finalize', 'Saving the changes', async () => {
    const unconfirmed: ReadonlyMap<string, Unconfirmed> = applied.unconfirmed;
    const judged = judge(
      { ...applied.itinerary, logistics: checked.logistics, days: told, updatedAt: nowIso },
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

  const summary = [...applied.notes.values(), ...notes, ...applied.rejected];
  await emit({
    type: 'result',
    itinerary: finished.itinerary,
    changeSummary: clip(
      (summary.length > 0 ? [...new Set(summary)] : ['Re-timed the rest of the day.']).join(' '),
      1200,
    ),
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
  { frozen, now, replan }: { frozen: ReadonlySet<string>; now?: Moment; replan: boolean },
): Rules {
  const base = dayWindow(preferences);
  const numbers = original.days.map((d) => d.dayNumber);
  const slots = new Map<string, Slot>();
  const holds = new Map<string, number>();
  for (const activity of checked.days.flatMap((d) => d.activities)) {
    fileStop(activity, { slots, holds });
    const time = tryParseTime(activity.time);
    // an edit keeps the rest of the plan where it was; replanning only holds meals and nights out
    if (!replan && time !== null) holds.set(activity.id, time);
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
    strict: !replan,
    buffer: replan ? 0 : pace.bufferMinutes,
    maxStops: Number.MAX_SAFE_INTEGER,
    frozen: new Set(frozen),
    keep: new Set(applied.added),
  };
}
