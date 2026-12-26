/**
 * Planning a trip: research, check the places named, draft, verify every stop, route, schedule and
 * repair. The model proposes; code and provider data decide.
 */
import type { GenerateRequest } from '../../../shared/api.ts';
import {
  dateRange,
  formatTime,
  hasFreeTime,
  haversineMeters,
  legPreferences,
} from '../../../shared/engine/index.ts';
import { countLabel } from '../../../shared/format.ts';
import type { ActivityWarning, DailyWeather, DayPlan, Itinerary } from '../../../shared/schemas.ts';
import { anySignal } from '../../lib/abort.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { AppError } from '../../lib/errors.ts';
import { stableId } from '../../lib/hash.ts';
import { requireLlm } from '../../lib/llm.ts';
import type { AppDeps } from '../../types.ts';
import { countryName } from '../../providers/places/proximity.ts';
import { CITY_RADIUS_METERS, createAreaFinder, middleOf } from './areas.ts';
import {
  assembleDays,
  createStopLookup,
  findWishes,
  listed,
  type Assembled,
  type AssembleContext,
} from './assemble.ts';
import { runClock, tolerate } from './async.ts';
import {
  createLegBook,
  issuesOf,
  orderDay,
  repairDays,
  repairNotes,
  settle,
  withoutShut,
  type LegBook,
  type Rules,
} from './board.ts';
import {
  languageCode,
  pinnedPlaces,
  planningStart,
  planningWindow,
  readRequest,
  requireRealDates,
  travelModes,
  type TripRequest,
} from './context.ts';
import { draftDays, draftOutline, hasTimeToPlan, type DraftContext, type DraftDay } from './draft.ts';
import type { AppliedEdits, VerifyStop } from './edits.ts';
import {
  chooseBudget,
  closedNotes,
  coverImage,
  dayTitle,
  forecast,
  inBrief,
  namesUnconfirmed,
  plannedCost,
  providerWarnings,
  sealItinerary,
  tripTitle,
  whereabouts,
  withTrueWords,
} from './finish.ts';
import { judge } from './judge.ts';
import { CAPS, LIMITS, type Limits } from './limits.ts';
import { emptyDays, findProblems, repairWithModel } from './modelRepair.ts';
import { needsNotes } from './needs.ts';
import { researchSources, researchTrip, type Research } from './research.ts';
import { createResolver, tripStopFinder } from './resolve.ts';
import { fileStop } from './schedule.ts';
import { locateStay } from './stay.ts';
import { stageEvents, type PlanEmit } from './stages.ts';
import { cleanName, includesPlaceName } from './text.ts';

const allStops = (days: DayPlan[]) => days.flatMap((d) => d.activities);

export function planRules(request: TripRequest, plan: Assembled): Rules {
  const numbers = plan.days.map((d) => d.dayNumber);
  return {
    windowFor: (day) => planningWindow(request, day, numbers),
    hours: (activity) => (activity.place ? plan.hours[activity.place.id] : undefined),
    slots: plan.slots,
    holds: plan.holds,
    buffer: request.pace.bufferMinutes,
    maxStops: request.pace.maxActivitiesPerDay,
    frozen: new Set(),
    keep: plan.keep,
  };
}

/**
 * How bad a plan is: the model's repair is kept only when this goes down. A stop that was given up
 * for it counts like one that nobody could confirm.
 */
function penalty(itinerary: Itinerary, rules: Rules, givenBudget: boolean, lost: number): number {
  const issues = itinerary.days.reduce(
    (sum, day) => sum + issuesOf(day, rules).reduce((n, i) => n + i.weight, 0),
    0,
  );
  const over = givenBudget && plannedCost(itinerary) > itinerary.totalBudget ? 40 : 0;
  return issues + over + 30 * emptyDays(itinerary, rules).length + 60 * lost;
}

const stopSet = (day: DayPlan) =>
  `${day.dayNumber}:${day.activities
    .map((a) => a.id)
    .sort()
    .join('|')}`;

const signature = (day: DayPlan) => day.activities.map((a) => `${a.id}:${a.place?.id ?? ''}`).join('|');

/** Routes the days whose stops or order changed since they were last routed. */
function createRouter(legs: LegBook, signal: AbortSignal) {
  const routed = new Map<number, string>();
  return async (days: DayPlan[]): Promise<DayPlan[]> =>
    mapLimit(
      days,
      2,
      async (day) => {
        if (routed.get(day.dayNumber) === signature(day)) return legs.apply(day);
        routed.set(day.dayNumber, signature(day));
        return legs.route(day);
      },
      signal,
    );
}

/** How much of the drafting is over once the outline is there. The days are written side by side. */
const OUTLINE_PART = 0.4;

export async function generateTrip(
  deps: AppDeps,
  req: GenerateRequest,
  emit: PlanEmit,
  signal: AbortSignal,
  limits: Limits = LIMITS,
): Promise<void> {
  const run = new AbortController();
  try {
    await planTrip(deps, req, emit, anySignal([signal, run.signal]), limits);
  } finally {
    // a run that failed may have lookups under way that nobody waits for
    run.abort();
  }
}

async function planTrip(
  deps: AppDeps,
  req: GenerateRequest,
  emit: PlanEmit,
  signal: AbortSignal,
  limits: Limits,
): Promise<void> {
  const llm = requireLlm(deps);
  const within = runClock(limits.runMs);
  const asked = readRequest(req.input, req.profile);
  const { input, preferences } = asked;
  requireRealDates([input.startDate]);
  if (!cleanName(input.destination)) {
    throw new AppError('bad_request', 'Tell us where you want to go.');
  }
  const dates = dateRange(input.startDate, input.durationDays);
  // a trip into the year 10000 has days that no calendar here can hold
  requireRealDates(dates);
  const lang = languageCode(preferences);
  const { stage, progress, waiting } = stageEvents(emit, signal);
  const lookups = {
    limits,
    signal,
    languageCode: lang,
    left: () => within(Infinity, limits.afterVerifyMs),
  };
  const resolver = createResolver(deps, lookups);
  const findArea = createAreaFinder(deps, lookups);

  const research: Research = await stage(
    'research',
    `Looking up ${asked.destination}: weather, holidays and travel notes`,
    () => researchTrip(deps, asked, dates, findArea, limits, signal),
  );
  const { destination } = research;
  if (!destination.center) await progress('The destination could not be placed on a map.');
  // of several places of that name, the one picked is named in full
  const request: TripRequest = {
    ...asked,
    destination: destination.name,
    country: destination.picked ? countryName(destination.countryCodes[0]) : undefined,
    from: planningStart(research.timeZone, dates, deps.now()),
  };
  const currency = request.currency ?? currencyOf(research) ?? 'EUR';
  const money = { travelers: request.travelers, currency };
  const pinned = pinnedPlaces(input.wishlist, deps.places.id);
  const findStop = tripStopFinder(resolver, findArea, destination, pinned);
  const lookUp = createStopLookup(findStop, signal);
  const assembling: AssembleContext = {
    request,
    destination,
    resolver,
    findArea,
    pinned,
    findStop,
    lookUp,
    money,
    signal,
  };

  const wishes = await stage(
    'candidates',
    request.mustVisit.length > 0
      ? 'Checking the places you want to see'
      : 'Preparing what the plan has to respect',
    () => findWishes(assembling, limits.wishesMs),
  );
  if (wishes.length > 0) {
    const found = wishes.filter((w) => w.resolution.status === 'matched').length;
    await progress(`Found ${found} of ${countLabel(wishes.length, 'place')} you named`);
  }

  // a few lookups, one after another: they are done by the time the days are written
  const staying = locateStay(deps, resolver, input.logistics.accommodation, {
    destination: destination.places[0]?.name ?? destination.name,
    near: destination.center,
    signal: anySignal([signal, AbortSignal.timeout(limits.wishesMs)]),
  });
  // a run that fails before anyone waits for it leaves nothing behind
  staying.catch(() => undefined);

  const drafting: DraftContext = { llm, request, research, currency, dates, limits, within, signal };
  const draft = await stage('draft', `Drafting ${countLabel(dates.length, 'day')}`, async () => {
    const outline = await waiting('Still working on the outline', limits.progressEveryMs, () =>
      draftOutline(drafting),
    );
    await emit({
      type: 'outline',
      title: outline.title,
      days: outline.days.map(({ dayNumber, date, title }) => ({ dayNumber, date, title })),
    });
    await progress('Filling in each day', OUTLINE_PART);
    let drafted = 0;
    const days = await draftDays(drafting, outline, (day) => {
      // the free map services take a request a second: this day is looked up while others are written
      for (const stop of day.stops) void lookUp(stop, day);
      drafted += 1;
      const done = OUTLINE_PART + (1 - OUTLINE_PART) * (drafted / outline.days.length);
      return progress(`Drafted day ${day.dayNumber}: ${day.title}`, done);
    });
    return { ...outline, days, outlined: outline.days };
  });

  const proposed = draft.days.reduce((sum, d) => sum + d.stops.length, 0);
  const plan = await stage('verify', `Checking ${countLabel(proposed, 'stop')} against real places`, () => {
    // free map services answer about once a second, so say how far along it is
    const step = Math.max(2, Math.ceil(proposed / 6));
    const onChecked = async (done: number, total: number) => {
      if (done % step === 0 && done < total) {
        await progress(`Checked ${done} of ${total} places`, done / total);
      }
    };
    return assembleDays({ ...assembling, onChecked }, draft.days, wishes);
  });
  if (allStops(plan.days).length === 0 && hasTimeToPlan(drafting)) {
    throw new AppError(
      'invalid_model_output',
      'The planner found no real places for this trip. Please try again.',
    );
  }
  const confirmed = allStops(plan.days).filter((a) => a.place).length;
  await progress(`Confirmed ${confirmed} of ${countLabel(allStops(plan.days).length, 'stop')}`);
  const where = await whereabouts(
    deps,
    { destination: plan.destination, findArea, timeZone: research.timeZone },
    plan.days,
    within(limits.researchMs, limits.finishMs),
    signal,
  );

  const legs = createLegBook(
    deps,
    {
      modes: travelModes(preferences),
      preferences: legPreferences(preferences, input.logistics.arrival.type),
      currency,
      travelers: request.travelers,
      timeZone: where.timeZone,
      languageCode: lang,
    },
    { limits, signal, left: () => within(Infinity, limits.finishMs) },
  );
  const route = createRouter(legs, signal);
  const rules = planRules(request, plan);
  const accommodation = await staying;
  const stay = accommodation.coordinates;
  /** A day in another city starts and ends there, wherever the trip's one hotel is. */
  const inOrder = (day: DayPlan) => {
    const middle = middleOf(day);
    const from = stay && middle && haversineMeters(stay, middle) <= CITY_RADIUS_METERS ? stay : undefined;
    return orderDay(day, rules, legs, from);
  };

  const days = await stage('routes', 'Working out how to get between stops', () =>
    route(plan.days.map(inOrder)),
  );

  const nowIso = deps.now().toISOString();
  const shell: Itinerary = {
    schemaVersion: 2,
    id: stableId('trip', input, nowIso),
    destination: request.destination,
    title: draft.title,
    summary: draft.summary,
    totalBudget: request.budget ?? 0,
    currency,
    days,
    logistics: { ...input.logistics, accommodation },
    wishlist: input.wishlist ?? [],
    startDate: input.startDate,
    durationDays: input.durationDays,
    travelers: request.travelers,
    interests: input.interests,
    preferences,
    notes: input.notes,
    ...(where.center ? { center: where.center } : {}),
    ...(where.countryCode ? { countryCode: where.countryCode } : {}),
    ...(where.timeZone ? { timeZone: where.timeZone } : {}),
  };
  const notes = [...plan.notes];
  notes.push(...leftFreeNotes(request, days));
  const unknown = !destination.sure && !destination.center && confirmed === 0;
  if (unknown && ![...plan.unconfirmed.values()].includes('failed')) {
    notes.push(`We could not find ${request.destination} on the map. Check how it is spelled.`);
  }
  /** What the repairs did to each stop and day. */
  let repairs = new Map<string, string>();

  /**
   * Code first: move, swap and drop. Changed days are routed again, which may need one more pass. What
   * `drafted` has on top comes back where there is room for it.
   */
  async function tidy(start: DayPlan[], drafted = start): Promise<DayPlan[]> {
    let next = start;
    for (let round = 0; round < 2; round++) {
      const repaired = repairDays(next, rules, legs, drafted);
      // a day that gained or lost a stop may now have a shorter way round
      const had = new Set(next.map(stopSet));
      const ordered = repaired.map((day) => (had.has(stopSet(day)) ? day : inOrder(day)));
      next = (await route(ordered)).map((day) => settle(day, rules, legs));
      if (next.every((day) => issuesOf(day, rules).every((i) => i.kind !== 'late'))) break;
    }
    return next;
  }

  const itinerary = await stage('schedule', 'Fitting each day around opening hours', async () => {
    let current: Itinerary = { ...shell, days: await tidy(days) };
    /** The model's changes, once they are part of the plan. */
    let fix: AppliedEdits | undefined;

    const problems = findProblems(current, rules, request.budget !== undefined);
    const ms = within(limits.repairMs, limits.afterVerifyMs);
    if (problems.length > 0 && ms >= limits.leastModelMs) {
      await progress(`Fixing ${countLabel(problems.length, 'problem')} code could not solve`);
      const verify: VerifyStop = (proposal, day) =>
        plan.findStop(proposal, { city: day.city ?? '', date: day.date });
      const proposed = await repairWithModel(current, problems, {
        llm,
        profile: req.profile,
        preferences,
        rules,
        verify: async (proposal, day) => {
          const found = await verify(proposal, day);
          // the new stop needs its hours before it can be scheduled
          if (found.status === 'matched' && found.details?.openingHours) {
            plan.hours[found.place.id] = found.details.openingHours;
          }
          return found;
        },
        ms,
        signal,
        nowIso,
      });
      if (proposed) {
        const before = penalty(current, rules, request.budget !== undefined, 0);
        // a dinner it brought in is held for the evening like any other
        for (const stop of allStops(proposed.itinerary.days)) {
          if (proposed.added.has(stop.id)) fileStop(stop, plan);
        }
        const fixedDays = await tidy(proposed.itinerary.days);
        const candidate = { ...current, days: fixedDays };
        const fewer = Math.max(0, allStops(current.days).length - allStops(fixedDays).length);
        const lost = fewer + proposed.unconfirmed.size;
        const after = penalty(candidate, rules, request.budget !== undefined, lost);
        const kept = [...rules.keep].every((id) => allStops(fixedDays).some((a) => a.id === id));
        if (after < before && kept) {
          current = candidate;
          fix = proposed;
          for (const [id, reason] of fix.unconfirmed) plan.unconfirmed.set(id, reason);
          for (const [id, details] of fix.details) plan.details.set(id, details);
        }
      }
    }

    /** Of these days, the stops that the model did or did not change. */
    const about = (list: DayPlan[], byModel: boolean) =>
      list.map((day) => ({
        ...day,
        activities: day.activities.filter((a) => (fix?.notes.has(a.id) ?? false) === byModel),
      }));
    const untouched = about(days, false);
    const changed = about(fix?.itinerary.days ?? [], true);

    const { days: open, shut } = withoutShut(current.days, rules);
    if (shut.size > 0) {
      const wanted = untouched.map((day, i) => ({
        ...day,
        activities: [...day.activities, ...(changed[i]?.activities ?? [])],
      }));
      current = { ...current, days: await tidy(open, wanted) };
    }
    repairs = new Map([
      ...repairNotes(untouched, current.days, rules, shut),
      ...(fix?.notes ?? []),
      ...repairNotes(changed, current.days, rules, shut),
    ]);
    return current;
  });

  const finished = await stage('finalize', 'Putting your trip together', async () => {
    const ms = within(limits.finishMs);
    const extra = <T>(work: (s: AbortSignal) => Promise<T>) => tolerate(work, undefined, ms, signal);
    // the middle of an island may be a mountain, whose weather is that of no day
    const isMiddle = plan.destination.box !== undefined && where.center === plan.destination.center;
    const spent = { days: itinerary.days, center: isMiddle ? undefined : where.center };
    const [weather, coverImageUrl] = await Promise.all([
      extra((s) => forecast(deps, spent, limits.researchMs, s)),
      extra((s) => coverImage(deps, destination, lang?.slice(0, 2), limits.researchMs, s)),
    ]);
    return finalize(deps, {
      itinerary,
      request,
      research,
      plan,
      written: [...draft.outlined, ...draft.days],
      proposedBudget: draft.proposedBudget,
      weather: weather ?? research.weather,
      coverImageUrl,
      model: draft.model,
    });
  });

  const stops = allStops(finished.itinerary.days);
  await emit({
    type: 'result',
    itinerary: finished.itinerary,
    changeSummary: inBrief(
      [
        `Planned ${countLabel(stops.length, 'stop')} over ${countLabel(dates.length, 'day')}.`,
        ...closedNotes(finished.itinerary.days),
        ...notes,
        ...repairs.values(),
      ],
      needsNotes(preferences, stops, ({ place }) => (place ? plan.details.get(place.id) : undefined)),
    ),
    warnings: [
      ...finished.warnings,
      ...providerWarnings(
        resolver.failures(),
        legs.estimated(),
        namesUnconfirmed(deps.places.content, finished.itinerary),
      ),
    ],
    grounding: research.grounded?.grounding,
  });
}

/** Why there is no plan for a day, or a late start to one. */
function leftFreeNotes(request: TripRequest, days: readonly DayPlan[]): string[] {
  const numbers = days.map((d) => d.dayNumber);
  const usual = { ...request, from: undefined };
  const windows = days.map((day) => ({
    name: `day ${day.dayNumber}`,
    usual: planningWindow(usual, day, numbers),
    left: planningWindow(request, day, numbers),
  }));
  const over = windows.filter((w) => hasFreeTime(w.usual) && !hasFreeTime(w.left));
  const late = windows.filter((w) => hasFreeTime(w.left) && w.left.start > w.usual.start);
  const gone = windows.every((w) => !hasFreeTime(w.left)) && over.length < windows.length;
  return [
    ...(over.length > 0
      ? [
          `It is too late to plan ${listed(
            over.map((w) => w.name),
            5,
          )}.`,
        ]
      : []),
    ...late.map((w) => `The plan for ${w.name} starts at ${formatTime(w.left.start)}, as the day has begun.`),
    ...(gone ? ['Your arrival and departure leave no time for plans.'] : []),
  ];
}

const currencyOf = (research: Research) => {
  const code = research.country?.currencyCode?.toUpperCase();
  return code && /^[A-Z]{3}$/.test(code) ? code : undefined;
};

interface Finalize {
  itinerary: Itinerary;
  request: TripRequest;
  research: Research;
  plan: Assembled;
  /** The days as the model wrote them, in both passes: its words are about the stops they had. */
  written: DraftDay[];
  proposedBudget: number | undefined;
  weather: Map<string, DailyWeather>;
  /** The model that wrote the plan. */
  model: string;
  coverImageUrl: string | undefined;
}

function wishlistWithAdded(itinerary: Itinerary): Itinerary['wishlist'] {
  const stops = allStops(itinerary.days).map((a) => a.title);
  // matching takes a comparison per place and stop: only as many places as planning read are matched
  let left: number = CAPS.importsRead;
  return itinerary.wishlist.map((item) => {
    const read = item.places?.slice(0, Math.max(0, left)) ?? [];
    left -= read.length;
    const added = read.some((p) => stops.some((title) => includesPlaceName(title, p.name)));
    return added ? { ...item, addedToPlan: true } : item;
  });
}

function finalize(deps: AppDeps, f: Finalize): { itinerary: Itinerary; warnings: ActivityWarning[] } {
  const { request, research, plan, weather, coverImageUrl, model } = f;
  const now = deps.now().toISOString();
  const budgeted: Itinerary = {
    ...f.itinerary,
    totalBudget: chooseBudget(request.budget, f.proposedBudget, plannedCost(f.itinerary)),
  };
  const namesOf = (days: readonly DraftDay[]) => days.flatMap((d) => d.stops.map((s) => s.name));
  const days = budgeted.days.map((day) =>
    withTrueWords(day, {
      then: namesOf(f.written.filter((d) => d.dayNumber === day.dayNumber)),
      now: [day],
      title: dayTitle(day.dayNumber, day.city ?? request.destination),
    }),
  );
  const { title, summary } = withTrueWords(budgeted, {
    then: namesOf(f.written),
    now: days,
    title: tripTitle(days.length, request.destination),
  });
  const sources = researchSources(research);
  // the app checks a trip without this date again: what there was no time for is looked up then
  const stops = allStops(budgeted.days);
  const checked = stops.some((a) => a.place) && !stops.some((a) => plan.unconfirmed.get(a.id) === 'failed');
  const judged = judge(
    { ...budgeted, title, summary, days, wishlist: wishlistWithAdded(budgeted) },
    {
      hours: plan.hours,
      preferences: request.preferences,
      unconfirmed: plan.unconfirmed,
      weather,
    },
  );

  const itinerary = sealItinerary({
    ...judged.itinerary,
    ...(coverImageUrl ? { coverImageUrl } : {}),
    ...(sources.length > 0 ? { sources } : {}),
    createdAt: now,
    updatedAt: now,
    ...(checked ? { verifiedAt: now } : {}),
    generatedBy: {
      model,
      pipeline: 'research-draft-verify',
      mode: deps.env.mock ? 'mock' : 'live',
    },
  });
  return { itinerary, warnings: judged.tripWarnings };
}
