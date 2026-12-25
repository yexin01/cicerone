/**
 * Planning entry points.
 *
 * Foundation version: a small but complete pipeline (research, candidates, draft, verify, routes,
 * schedule, finalize) over whatever providers are configured. Replace the insides; keep the exports.
 */
import { z } from 'zod';
import type {
  AlternativesRequest,
  AlternativesResponse,
  GenerateRequest,
  ParseTripRequest,
  ParseTripResponse,
  PlanStage,
  PlanStreamEvent,
  RefineRequest,
  VerifyRequest,
  VerifyResponse,
} from '../../../shared/api.ts';
import type { ProposedChange } from '../../../shared/ops.ts';
import {
  ActivityTypeSchema,
  DateSchema,
  ItinerarySchema,
  TimeSchema,
  type Activity,
  type ActivityType,
  type ActivityWarning,
  type DayPlan,
  type Itinerary,
  type PlaceDetails,
  type PlaceRef,
  type PlaceSummary,
  type TravelLeg,
  type TravelMode,
  type TravelPreferences,
} from '../../../shared/schemas.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { addDays, weekdayOf } from '../../lib/dates.ts';
import { AppError, throwIfAborted } from '../../lib/errors.ts';
import { stableId } from '../../lib/hash.ts';
import { requireLlm } from '../../lib/llm.ts';
import { clip } from '../../lib/prompt.ts';
import { computeLegChain } from '../../lib/routing.ts';
import { hoursForDay, isOpenAt } from '../../providers/places/demoHours.ts';
import type { AppDeps } from '../../types.ts';
import { withPayload } from '../payload.ts';

export type PlanEmit = (event: PlanStreamEvent) => void | Promise<void>;

const DraftSchema = z.object({
  title: z.string(),
  summary: z.string(),
  days: z.array(
    z.object({
      title: z.string(),
      stops: z.array(
        z.object({
          name: z.string(),
          type: ActivityTypeSchema,
          time: TimeSchema,
          durationMinutes: z.number().int().min(15).max(480),
          description: z.string(),
          /** In the trip currency. */
          costPerPerson: z.number().nonnegative(),
        }),
      ),
    }),
  ),
});

const RefinementSchema = z.object({
  /** Empty when nothing on the day may be changed. */
  replaceActivityId: z.string(),
  replacementName: z.string(),
  changeSummary: z.string(),
});

const AlternativeIdeasSchema = z.object({
  options: z.array(z.object({ query: z.string(), reason: z.string() })).min(1),
});

const ParsedTripSchema = z.object({
  destination: z.string().max(200).optional(),
  startDate: DateSchema.optional(),
  durationDays: z.number().int().min(1).max(30).optional(),
  travelers: z.number().int().min(1).max(50).optional(),
  interests: z.array(z.string()).max(30).default([]),
  budgetAmount: z.number().nonnegative().optional(),
  currency: z.string().optional(),
  notes: z.string().max(2000).optional(),
});

/** Stops of these kinds are not places, so there is nothing to look up. */
const NOT_A_PLACE: readonly ActivityType[] = ['logistics', 'blocked', 'transport', 'custom'];
const DEFAULT_MODES: TravelMode[] = ['walk', 'transit', 'drive'];
const DEFAULT_MAX_WALK_MINUTES = 20;

const toMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const toTime = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** Runs `work`; a provider that fails yields `fallback`, a cancelled request still throws. */
async function optional<T>(work: Promise<T>, fallback: T, signal: AbortSignal): Promise<T> {
  try {
    return await work;
  } catch {
    throwIfAborted(signal);
    return fallback;
  }
}

function placeRef(place: PlaceSummary): PlaceRef {
  return { provider: place.provider, id: place.id, name: place.name, address: place.address };
}

async function legsBetween(
  deps: AppDeps,
  activities: Activity[],
  preferences: TravelPreferences,
  currency: string,
  travelers: number | undefined,
  signal: AbortSignal,
): Promise<void> {
  const chain = await computeLegChain(deps.routing, {
    points: activities.map((a) => ({ location: a.coordinates })),
    modes: preferences.transportModes?.length ? preferences.transportModes : DEFAULT_MODES,
    currency,
    travelers,
    signal,
  });
  const maxWalk = preferences.maxWalkMinutes ?? DEFAULT_MAX_WALK_MINUTES;
  activities.forEach((activity, i) => {
    const options = chain[i] ?? [];
    const walk = options.find((o) => o.mode === 'walk' && o.durationMinutes <= maxWalk);
    const selected = walk ?? options.find((o) => o.mode === 'transit') ?? options[0];
    const leg: TravelLeg | undefined = selected && {
      options,
      selectedOptionId: selected.id,
      computedAt: deps.now().toISOString(),
    };
    activity.leg = leg;
  });
}

/** Gives ascending start times that leave room for the travel between stops. */
function schedule(day: DayPlan, dayStart: string): void {
  let free = toMinutes(dayStart);
  let travel = 0;
  const kept: Activity[] = [];
  for (const activity of day.activities) {
    const earliest = Math.max(free + travel, toMinutes(activity.time));
    const start = Math.ceil(earliest / 5) * 5;
    if (start > 23 * 60 + 45) break;
    activity.time = toTime(start);
    kept.push(activity);
    free = start + activity.durationMinutes;
    travel = activity.leg?.options.find((o) => o.id === activity.leg?.selectedOptionId)?.durationMinutes ?? 0;
  }
  const last = kept.at(-1);
  if (last) last.leg = undefined;
  day.activities = kept;
}

function closedWarning(activity: Activity, date: string, details: PlaceDetails): ActivityWarning[] {
  const hours = details.openingHours;
  if (!hours || isOpenAt(hours, weekdayOf(date), toMinutes(activity.time))) return [];
  return [
    {
      code: 'closed',
      severity: 'warn',
      message: `${details.name} may be closed at ${activity.time} (${hoursForDay(hours, weekdayOf(date))}).`,
    },
  ];
}

function mustVisitNames(req: GenerateRequest): string[] {
  const typed = req.input.mustVisit?.split(/[,;\n]/) ?? [];
  const imported = (req.input.wishlist ?? []).flatMap((item) => item.places?.map((p) => p.name) ?? []);
  return [...new Set([...typed, ...imported].map((name) => name.trim()).filter(Boolean))].slice(0, 10);
}

export async function generateTrip(
  deps: AppDeps,
  req: GenerateRequest,
  emit: PlanEmit,
  signal: AbortSignal,
): Promise<void> {
  const llm = requireLlm(deps);
  const { input, profile } = req;
  const { destination, travelers, durationDays, startDate } = input;
  const preferences: TravelPreferences = { ...profile?.preferences, ...input.preferences };

  const stage = async <T>(name: PlanStage, message: string, work: () => Promise<T>): Promise<T> => {
    throwIfAborted(signal);
    await emit({ type: 'stage', stage: name, status: 'start', message });
    const result = await work();
    throwIfAborted(signal);
    await emit({ type: 'stage', stage: name, status: 'done' });
    return result;
  };

  const research = await stage('research', `Looking up ${destination}`, async () => {
    const picked = input.destinationPlace;
    const [found] = picked?.location
      ? []
      : await deps.geocoding.geocode({ query: destination, limit: 1, signal });
    const center = picked?.location ?? found?.location;
    const code = (picked?.countryCode ?? found?.countryCode)?.toUpperCase();
    const countryCode = code?.length === 2 ? code : undefined;
    const country = countryCode ? await optional(deps.facts.country(countryCode), null, signal) : null;
    const timeZone = center ? await optional(deps.geocoding.timeZone(center, signal), null, signal) : null;
    return { center, countryCode, country, timeZone };
  });
  const currency = input.currency ?? research.country?.currencyCode ?? 'EUR';

  const wanted = mustVisitNames(req);
  const candidates = await stage('candidates', 'Collecting places worth your time', async () => {
    const queries = [
      ...wanted.map((name) => ({ query: `${name}, ${destination}`, limit: 1 })),
      { query: `things to do in ${destination}`, limit: 20 },
      { query: `food in ${destination}`, limit: 15 },
    ];
    const found = await mapLimit(
      queries,
      3,
      ({ query, limit }) => deps.places.searchText({ query, near: research.center, limit, signal }),
      signal,
    );
    const unique = [...new Map(found.flat().map((p) => [p.id, p])).values()];
    return mapLimit(
      unique,
      4,
      async (place) => ({
        place,
        details: await optional(
          deps.places.getDetails(place.id, { level: 'planning', nameHint: place.name, signal }),
          null,
          signal,
        ),
      }),
      signal,
    );
  });
  await emit({ type: 'progress', message: `Found ${candidates.length} places to choose from` });

  const dates = Array.from({ length: durationDays }, (_, i) => addDays(startDate, i));
  const draft = await stage('draft', `Drafting ${durationDays} days`, async () => {
    const result = await llm.generateObject({
      tier: 'smart',
      purpose: 'planner.draft',
      schema: DraftSchema,
      system: 'You are a careful travel planner. Prefer the candidate places and keep their exact names.',
      prompt: withPayload(`Plan a ${durationDays} day trip to ${destination}.`, {
        destination,
        travelers,
        currency,
        interests: input.interests,
        preferences,
        notes: input.notes,
        mustVisit: wanted,
        days: dates.map((date) => ({ date, weekday: weekdayOf(date) })),
        candidates: candidates.map(({ place, details }) => ({
          name: place.name,
          type: place.primaryType,
          location: place.location,
          priceLevel: place.priceLevel,
          blurb: place.blurb,
          openingHours: details?.openingHours,
        })),
      }),
      signal,
    });
    return result.object;
  });

  const days = dates.map((date, i) => ({
    date,
    dayNumber: i + 1,
    title: draft.days[i]?.title ?? 'Free day',
    stops: draft.days[i]?.stops ?? [],
  }));
  await emit({
    type: 'outline',
    title: draft.title,
    days: days.map(({ dayNumber, date, title }) => ({ dayNumber, date, title })),
  });

  const byName = new Map(candidates.map((c) => [c.place.name.toLowerCase(), c]));
  const hoursById = new Map<string, PlaceDetails>();
  const stopCount = days.reduce((sum, day) => sum + day.stops.length, 0);
  const plan = await stage('verify', `Checking ${stopCount} stops and their opening hours`, () =>
    mapLimit(
      days,
      2,
      async ({ stops, ...day }): Promise<DayPlan> => ({
        ...day,
        city: destination,
        activities: await mapLimit(
          stops,
          3,
          async (stop, i): Promise<Activity> => {
            const lookUp = !NOT_A_PLACE.includes(stop.type);
            let match = lookUp ? byName.get(stop.name.toLowerCase()) : undefined;
            if (lookUp && !match) {
              const [place] = await optional(
                deps.places.searchText({ query: stop.name, near: research.center, limit: 1, signal }),
                [],
                signal,
              );
              if (place) match = { place, details: null };
            }
            if (match?.details) hoursById.set(match.place.id, match.details);
            return {
              id: `act-${day.dayNumber}-${i + 1}`,
              time: stop.time,
              title: stop.name,
              description: stop.description,
              location: match?.place.address ?? '',
              type: stop.type,
              durationMinutes: stop.durationMinutes,
              estimatedCost: stop.costPerPerson * travelers,
              priceDetail: {
                category: stop.costPerPerson > 0 ? 'paid' : 'free',
                perPerson: stop.costPerPerson,
                amount: stop.costPerPerson * travelers,
                currency,
              },
              isLocked: false,
              feedback: 'neutral',
              coordinates: match?.place.location,
              place: match && placeRef(match.place),
              verification: match ? 'verified' : 'unverified',
              tags: match?.place.types,
            };
          },
          signal,
        ),
      }),
      signal,
    ),
  );

  await stage('routes', 'Working out how to get between stops', () =>
    mapLimit(
      plan,
      2,
      (day) => legsBetween(deps, day.activities, preferences, currency, travelers, signal),
      signal,
    ),
  );

  await stage('schedule', 'Fitting everything into each day', () => {
    for (const day of plan) {
      schedule(day, preferences.dayStart ?? '09:00');
      for (const activity of day.activities) {
        const details = activity.place && hoursById.get(activity.place.id);
        const warnings = details ? closedWarning(activity, day.date, details) : [];
        if (warnings.length > 0) activity.warnings = warnings;
      }
    }
    return Promise.resolve();
  });

  const itinerary = await stage('finalize', 'Putting your trip together', async () => {
    const now = deps.now().toISOString();
    const total = plan.flatMap((d) => d.activities).reduce((sum, a) => sum + a.estimatedCost, 0);
    return ItinerarySchema.parse({
      id: stableId('trip', input, now),
      destination,
      title: draft.title,
      summary: draft.summary,
      totalBudget: input.budgetAmount ?? Math.ceil(total / 50) * 50,
      currency,
      days: plan,
      logistics: input.logistics,
      wishlist: input.wishlist ?? [],
      startDate,
      durationDays,
      travelers,
      interests: input.interests,
      preferences,
      notes: input.notes,
      center: research.center,
      countryCode: research.countryCode,
      timeZone: research.timeZone ?? undefined,
      createdAt: now,
      updatedAt: now,
      verifiedAt: now,
      generatedBy: {
        model: (await llm.describe()).smart,
        pipeline: 'foundation',
        mode: deps.env.mock ? 'mock' : 'live',
      },
    } satisfies z.input<typeof ItinerarySchema>);
  });

  const count = itinerary.days.reduce((sum, day) => sum + day.activities.length, 0);
  await emit({
    type: 'result',
    itinerary,
    changeSummary: `Planned ${count} stops over ${durationDays} ${durationDays === 1 ? 'day' : 'days'}.`,
  });
}

export async function refineTrip(
  deps: AppDeps,
  req: RefineRequest,
  emit: PlanEmit,
  signal: AbortSignal,
): Promise<void> {
  const llm = requireLlm(deps);
  const itinerary: Itinerary = structuredClone(req.itinerary);
  const preferences: TravelPreferences = { ...req.profile?.preferences, ...itinerary.preferences };
  const dayNumber =
    req.dayNumber ??
    itinerary.days.find((d) => d.date === req.now?.date)?.dayNumber ??
    itinerary.days[0]?.dayNumber;
  const day = itinerary.days.find((d) => d.dayNumber === dayNumber);
  if (!day) throw new AppError('bad_request', 'That day is not part of the trip.');

  const stage = async <T>(name: PlanStage, message: string, work: () => Promise<T>): Promise<T> => {
    throwIfAborted(signal);
    await emit({ type: 'stage', stage: name, status: 'start', message });
    const result = await work();
    throwIfAborted(signal);
    await emit({ type: 'stage', stage: name, status: 'done' });
    return result;
  };

  // when re-planning during the trip, what has already started stays
  const cutoff = req.mode === 'replan_from_now' ? (req.now?.time ?? '00:00') : '00:00';
  const replaceable = await stage('research', 'Reading your current plan', () =>
    Promise.resolve(
      day.activities.filter(
        (a) => !a.isLocked && !a.isMandatory && a.time >= cutoff && !NOT_A_PLACE.includes(a.type),
      ),
    ),
  );

  const candidates = await stage('candidates', 'Looking for other options', async () => {
    const used = new Set(
      itinerary.days.flatMap((d) => d.activities.flatMap((a) => [a.place?.id, a.title.toLowerCase()])),
    );
    const found = await mapLimit(
      [`things to do in ${itinerary.destination}`, `food in ${itinerary.destination}`],
      2,
      (query) => deps.places.searchText({ query, near: itinerary.center, limit: 20, signal }),
      signal,
    );
    return found.flat().filter((p) => !used.has(p.id) && !used.has(p.name.toLowerCase()));
  });

  const idea = await stage('draft', 'Rethinking the day', async () => {
    const result = await llm.generateObject({
      tier: 'smart',
      purpose: 'planner.refine',
      schema: RefinementSchema,
      prompt: withPayload('Change one stop of the day as the traveler asks.', {
        instruction: req.instruction,
        replaceable: replaceable.map((a) => ({ id: a.id, title: a.title, type: a.type })),
        candidates: candidates.map((p) => ({ name: p.name, type: p.primaryType })),
      }),
      signal,
    });
    return result.object;
  });

  const target = replaceable.find((a) => a.id === idea.replaceActivityId);
  const replacement = candidates.find((p) => p.name === idea.replacementName);

  await stage('verify', 'Checking the new stop', () => {
    if (target && replacement) {
      Object.assign(target, {
        title: replacement.name,
        description: replacement.blurb ?? '',
        location: replacement.address ?? '',
        type: replacement.types?.includes('food') ? 'food' : 'culture',
        coordinates: replacement.location,
        place: placeRef(replacement),
        verification: 'verified',
        tags: replacement.types,
        why: clip(`You asked: ${req.instruction}`, 200),
        warnings: undefined,
        priceDetail: undefined,
        links: undefined,
        sources: undefined,
        tips: undefined,
        imageUrl: undefined,
        googleMapsUrl: undefined,
      } satisfies Partial<Activity>);
    } else {
      day.summary = [day.summary, clip(`Requested change: ${req.instruction}`, 200)]
        .filter(Boolean)
        .join(' · ');
    }
    return Promise.resolve();
  });

  await stage('routes', 'Updating travel times', () =>
    legsBetween(deps, day.activities, preferences, itinerary.currency, itinerary.travelers, signal),
  );
  await stage('schedule', 'Re-timing the day', () => {
    schedule(day, day.activities[0]?.time ?? '09:00');
    return Promise.resolve();
  });
  await stage('finalize', 'Saving the changes', () => {
    itinerary.updatedAt = deps.now().toISOString();
    return Promise.resolve();
  });

  await emit({
    type: 'result',
    itinerary,
    changeSummary:
      target && replacement
        ? idea.changeSummary
        : `No stop on day ${day.dayNumber} could be swapped, so your request is noted on the day.`,
  });
}

export async function verifyTrip(
  deps: AppDeps,
  req: VerifyRequest,
  signal: AbortSignal,
): Promise<VerifyResponse> {
  const { itinerary } = req;
  const stops = itinerary.days.flatMap((day) => day.activities.map((activity) => ({ day, activity })));

  const lookUp = async (activity: Activity): Promise<PlaceDetails | null> => {
    const fetch = (id: string) =>
      deps.places.getDetails(id, { level: 'planning', nameHint: activity.title, signal });
    if (activity.place?.provider === deps.places.id) {
      const known = await fetch(activity.place.id);
      if (known) return known;
    }
    const [match] = await deps.places.searchText({
      query: activity.title,
      near: activity.coordinates ?? itinerary.center,
      limit: 1,
      signal,
    });
    return match ? fetch(match.id) : null;
  };

  const checks = await mapLimit(
    stops,
    4,
    async ({ day, activity }): Promise<VerifyResponse['checks'][number]> => {
      if (NOT_A_PLACE.includes(activity.type)) {
        return { activityId: activity.id, verification: activity.verification ?? 'unverified', warnings: [] };
      }
      const details = await optional(lookUp(activity), null, signal);
      if (!details) {
        return {
          activityId: activity.id,
          verification: 'unverified',
          warnings: [
            {
              code: 'unverified_place',
              severity: 'info',
              message: 'This stop could not be matched to a real place.',
            },
          ],
        };
      }
      const hours = details.openingHours;
      const weekday = weekdayOf(day.date);
      return {
        activityId: activity.id,
        verification: 'verified',
        warnings: hours
          ? closedWarning(activity, day.date, details)
          : [{ code: 'hours_unknown', severity: 'info', message: 'Opening hours are not known.' }],
        place: placeRef(details),
        coordinates: details.location,
        openAtScheduledTime: hours ? isOpenAt(hours, weekday, toMinutes(activity.time)) : undefined,
        hoursForDay: hours ? hoursForDay(hours, weekday) : undefined,
      };
    },
    signal,
  );

  return { checks, tripWarnings: [], checkedAt: deps.now().toISOString(), provider: deps.places.id };
}

export async function suggestAlternatives(
  deps: AppDeps,
  req: AlternativesRequest,
  signal: AbortSignal,
): Promise<AlternativesResponse> {
  const llm = requireLlm(deps);
  const { itinerary, activityId, hint } = req;
  const all = itinerary.days.flatMap((d) => d.activities);
  const activity = all.find((a) => a.id === activityId);
  if (!activity) throw new AppError('not_found', 'That activity is not part of the trip.');

  const ideas = await llm.generateObject({
    tier: 'fast',
    purpose: 'planner.alternatives',
    schema: AlternativeIdeasSchema,
    prompt: withPayload('Suggest up to three kinds of replacement for one stop.', {
      destination: itinerary.destination,
      title: activity.title,
      type: activity.type,
      hint,
    }),
    signal,
  });

  const used = new Set(all.flatMap((a) => [a.place?.id, a.title.toLowerCase()]));
  const alternatives: ProposedChange[] = [];
  for (const { query, reason } of ideas.object.options.slice(0, 3)) {
    const places = await deps.places.searchText({
      query,
      near: activity.coordinates ?? itinerary.center,
      limit: 10,
      signal,
    });
    const place = places.find((p) => !used.has(p.id) && !used.has(p.name.toLowerCase()));
    if (!place) continue;
    used.add(place.id);
    alternatives.push({
      id: `alt-${activityId}-${alternatives.length + 1}`,
      summary: clip(`Swap ${activity.title} for ${place.name}`, 200),
      rationale: reason,
      ops: [
        {
          op: 'replace_activity',
          activityId,
          activity: {
            title: clip(place.name, 200),
            description: place.blurb,
            location: place.address,
            type: place.types?.includes('food') ? 'food' : 'culture',
            time: activity.time,
            durationMinutes: Math.min(24 * 60, Math.max(5, activity.durationMinutes)),
            coordinates: place.location,
            place: placeRef(place),
          },
        },
      ],
    });
  }
  return { alternatives };
}

export async function parseTripText(
  deps: AppDeps,
  req: ParseTripRequest,
  signal: AbortSignal,
): Promise<ParseTripResponse> {
  const llm = requireLlm(deps);
  const result = await llm.generateObject({
    tier: 'fast',
    purpose: 'planner.parse',
    schema: ParsedTripSchema,
    prompt: withPayload('Read the trip request and fill in only what it says.', {
      text: req.text,
      today: req.today ?? deps.now().toISOString().slice(0, 10),
    }),
    signal,
  });
  const draft = Object.fromEntries(
    Object.entries(result.object).filter(([, value]) => value !== undefined),
  ) as ParseTripResponse['draft'];

  const questions: [field: keyof typeof draft, question: string][] = [
    ['destination', 'Where would you like to go?'],
    ['startDate', 'When does the trip start?'],
    ['durationDays', 'How many days do you have?'],
    ['travelers', 'How many people are travelling?'],
  ];
  const open = questions.filter(([field]) => draft[field] === undefined);
  return {
    draft,
    missing: open.map(([field]) => field),
    questions: open.slice(0, 2).map(([, question]) => question),
  };
}
