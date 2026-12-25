/**
 * `propose_changes`: the only way the agent edits a trip, and it edits nothing. The model writes a
 * reduced form of the edit operations (no ids of its own, places, coordinates, links or
 * verification); this turns it into real operations, dry-runs them with locks respected, attaches
 * places found through the provider and sends the traveler a proposal to accept or dismiss.
 */
import { z } from 'zod';
import { haversineMeters } from '../../../../shared/engine/geo.ts';
import { applyOps, describeOps } from '../../../../shared/engine/ops.ts';
import { mergeWarnings, validateItinerary } from '../../../../shared/engine/validate.ts';
import { newId } from '../../../../shared/id.ts';
import {
  ItineraryOpSchema,
  ProposedChangeSchema,
  type ActivityPatch,
  type ItineraryOp,
  type NewActivity,
  type ProposedChange,
} from '../../../../shared/ops.ts';
import {
  ActivityTypeSchema,
  BudgetStyleSchema,
  DateSchema,
  MobilitySchema,
  PaceSchema,
  TimeSchema,
  TransferTypeSchema,
  TravelModeSchema,
  type Activity,
  type ActivityType,
  type ActivityWarning,
  type Itinerary,
  type LatLng,
  type OpeningHours,
  type PlaceProviderId,
  type PlaceRef,
  type TripLogistics,
} from '../../../../shared/schemas.ts';
import { mapLimit } from '../../../lib/concurrency.ts';
import { throwIfAborted } from '../../../lib/errors.ts';
import { effectivePreferences, today } from '../prompt.ts';
import { mentions, nameWords, oneLine, words, withoutUrls } from '../text.ts';
import { dayCenter, findStop, hoursAreOpenData, modelWarning, tripCenter } from '../trip.ts';
import type { KnownPlace } from './handles.ts';
import { defineTool, type ChatTool, type ToolResult, type Turn } from './turn.ts';

/* What the model may write ------------------------------------------------------------------- */

const Title = z.string().trim().min(1).max(200);
const Duration = z.number().int().min(5).max(1440);
const Cost = z.number().nonnegative().max(10_000_000);
const Tips = z.array(z.string().max(300)).max(5);
const Tags = z.array(z.string().max(40)).max(8);
const DayNumber = z.number().int().min(1);
const ActivityId = z.string().min(1).max(200);

const ModelActivity = z.object({
  title: Title,
  type: ActivityTypeSchema,
  description: z.string().max(2000).optional(),
  location: z.string().max(300).optional().describe('Area or address in words'),
  durationMinutes: Duration,
  time: TimeSchema.optional().describe('HH:MM; omit to let the scheduler place it'),
  estimatedCost: Cost.optional().describe('For the whole party, trip currency'),
  tips: Tips.optional(),
  why: z.string().max(400).optional().describe('Why it suits this traveler'),
  tags: Tags.optional(),
  placeHandle: z.string().max(20).optional().describe('Handle from lookup_places in this reply'),
});
type ModelActivity = z.infer<typeof ModelActivity>;

const ModelPatch = z.object({
  title: Title.optional(),
  type: ActivityTypeSchema.optional(),
  description: z.string().max(2000).optional(),
  location: z.string().max(300).optional(),
  durationMinutes: Duration.optional(),
  time: TimeSchema.optional(),
  estimatedCost: Cost.optional(),
  tips: Tips.optional(),
  why: z.string().max(400).optional(),
  tags: Tags.optional(),
  isLocked: z.boolean().optional(),
  isMandatory: z.boolean().optional(),
});

const Transfer = z.object({
  type: TransferTypeSchema.optional(),
  location: z.string().max(120).optional(),
  time: TimeSchema.optional(),
});

const ModelTripPatch = z.object({
  title: z.string().max(200).optional(),
  summary: z.string().max(600).optional(),
  totalBudget: z.number().nonnegative().max(100_000_000).optional(),
  travelers: z.number().int().min(1).max(50).optional(),
  interests: z.array(z.string().max(60)).max(20).optional(),
  startDate: DateSchema.optional(),
  notes: z.string().max(2000).optional(),
  preferences: z
    .object({
      pace: PaceSchema.optional(),
      budgetStyle: BudgetStyleSchema.optional(),
      dayStart: TimeSchema.optional(),
      dayEnd: TimeSchema.optional(),
      maxWalkMinutes: z.number().int().min(1).max(240).optional(),
      transportModes: z.array(TravelModeSchema).max(4).optional(),
      dietary: z.array(z.string().max(40)).max(10).optional(),
      mobility: MobilitySchema.optional(),
    })
    .optional(),
  logistics: z
    .object({
      arrival: Transfer.optional(),
      departure: Transfer.optional(),
      accommodation: z
        .object({ name: z.string().max(200).optional(), address: z.string().max(300).optional() })
        .optional(),
    })
    .optional(),
});

const ModelOp = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('add_activity'),
    dayNumber: DayNumber,
    afterActivityId: ActivityId.optional(),
    index: z.number().int().min(0).optional(),
    activity: ModelActivity,
  }),
  z.object({ op: z.literal('remove_activity'), activityId: ActivityId }),
  z.object({ op: z.literal('update_activity'), activityId: ActivityId, patch: ModelPatch }),
  z.object({ op: z.literal('replace_activity'), activityId: ActivityId, activity: ModelActivity }),
  z.object({
    op: z.literal('move_activity'),
    activityId: ActivityId,
    toDayNumber: DayNumber,
    toIndex: z.number().int().min(0).optional(),
  }),
  z.object({
    op: z.literal('reorder_day'),
    dayNumber: DayNumber,
    activityIds: z.array(ActivityId).max(60),
  }),
  z.object({ op: z.literal('update_trip'), patch: ModelTripPatch }),
  z.object({
    op: z.literal('update_day'),
    dayNumber: DayNumber,
    patch: z.object({ title: z.string().max(120).optional(), summary: z.string().max(600).optional() }),
  }),
]);
type ModelOp = z.infer<typeof ModelOp>;

export const ProposalParameters = z.object({
  summary: z.string().trim().min(1).max(200).describe('One line the traveler reads'),
  rationale: z.string().max(400).optional(),
  ops: z.array(ModelOp).min(1).max(40),
});

/* Turning it into real operations ------------------------------------------------------------ */

interface Problem {
  message: string;
  /** Wording fit for the traveler, when the refusal is worth showing. */
  shown?: string;
}

/** A new or replacing stop whose place still has to be attached. */
interface Placement {
  activity: NewActivity;
  dayNumber: number;
  known?: KnownPlace;
}

interface Draft {
  ops: ItineraryOp[];
  placements: Placement[];
  /** Set when the accommodation changed and needs to be located again. */
  stay?: TripLogistics['accommodation'];
  problems: Problem[];
}

/** Stops of these kinds are not venues, so there is nothing to look up. */
const NOT_A_VENUE: ReadonlySet<ActivityType> = new Set(['blocked', 'logistics', 'transport', 'custom']);
/** A search hit further from the trip than this is a namesake somewhere else. */
const MAX_PLACE_METERS = 60_000;

const clean = (text: string | undefined) => (text === undefined ? undefined : withoutUrls(text));
const line = (text: string | undefined) => (text === undefined ? undefined : oneLine(withoutUrls(text), 400));
const defined = <T extends object>(value: T): Partial<T> =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;

const cityWords = (itinerary: Itinerary) => [
  itinerary.destination,
  ...itinerary.days.map((d) => d.city ?? ''),
];

function newActivity(model: ModelActivity): NewActivity {
  return defined({
    ...model,
    // the handle is ours to resolve; it is not a field of a stop
    placeHandle: undefined,
    title: oneLine(withoutUrls(model.title), 200) || 'New stop',
    description: clean(model.description),
    location: line(model.location),
    why: line(model.why),
    tips: model.tips?.map((tip) => oneLine(withoutUrls(tip), 300)).filter(Boolean),
    tags: model.tags?.map((tag) => oneLine(withoutUrls(tag), 40)).filter(Boolean),
  }) as NewActivity;
}

/** A new title may only be kept on a verified stop if it still names the same venue. */
function namesSameVenue(before: string, after: string, ignore: string[]): boolean {
  const a = nameWords(before, ignore);
  const b = nameWords(after, ignore);
  if (a.length === 0) return b.length === 0;
  return a.every((w) => b.includes(w)) || b.every((w) => a.includes(w));
}

/** Guards against attaching one place to a stop that names another. */
function handleFits(activity: NewActivity, known: KnownPlace, ignore: string[]): boolean {
  const wanted = nameWords(activity.title, ignore);
  if (wanted.length === 0) return true;
  const there = new Set(
    nameWords([known.label, ...known.queries, activity.location ?? ''].join(' '), ignore),
  );
  return wanted.some((word) => there.has(word));
}

/**
 * Google's names and addresses may be shown on view-time cards but never written into a trip. In
 * `full` mode the model has seen the names, so text that repeats one is refused, unless the traveler
 * or the trip already used those words, or our query asked for them before Google first returned it
 * (a later query could just repeat what was read).
 */
function copiedFromGoogle(turn: Turn, itinerary: Itinerary): (text: string) => boolean {
  const { places } = turn.deps;
  if (places.id !== 'google' || places.content !== 'full') return () => false;

  const ignore = cityWords(itinerary);
  const stay = itinerary.logistics.accommodation;
  const ours = [
    ...turn.req.messages.filter((m) => m.role === 'user' && !m.isSystem).map((m) => m.text),
    ...itinerary.days.flatMap((d) => d.activities.flatMap((a) => [a.title, a.location, a.description])),
    stay.name,
    stay.address,
  ].flatMap(words);
  const phrase = (text: string) => ` ${words(text).join(' ')} `;

  return (text) =>
    turn.handles.all().some((place) => {
      const mine = new Set([...ours, ...words(place.queries[0] ?? '')]);
      return [place.label, place.address ?? ''].some((theirs) => {
        const identifying = nameWords(theirs, ignore);
        return (
          identifying.length > 0 &&
          !identifying.every((word) => mine.has(word)) &&
          phrase(text).includes(phrase(theirs))
        );
      });
    });
}

/** The free text an operation would store. */
function storedText(op: ItineraryOp): string[] {
  const of = (stop: ActivityPatch) => [
    stop.title,
    stop.location,
    stop.description,
    stop.why,
    ...(stop.tips ?? []),
    ...(stop.tags ?? []),
  ];
  const texts = () => {
    switch (op.op) {
      case 'add_activity':
      case 'replace_activity':
        return of(op.activity);
      case 'update_activity':
        return of(op.patch);
      case 'update_day':
        return [op.patch.title, op.patch.summary];
      case 'update_trip': {
        const { title, summary, notes, logistics } = op.patch;
        const stay = logistics?.accommodation;
        return [title, summary, notes, stay?.name, stay?.address];
      }
      default:
        return [];
    }
  };
  return texts().filter((text): text is string => Boolean(text));
}

function patchFor(model: z.infer<typeof ModelPatch>): ActivityPatch {
  return defined({
    ...model,
    title: model.title === undefined ? undefined : oneLine(withoutUrls(model.title), 200) || undefined,
    description: clean(model.description),
    location: line(model.location),
    why: line(model.why),
    tips: model.tips?.map((tip) => oneLine(withoutUrls(tip), 300)).filter(Boolean),
    tags: model.tags?.map((tag) => oneLine(withoutUrls(tag), 40)).filter(Boolean),
  });
}

type TripOpPatch = Extract<ItineraryOp, { op: 'update_trip' }>['patch'];

function mergeLogistics(
  current: TripLogistics,
  change: NonNullable<z.infer<typeof ModelTripPatch>['logistics']>,
): TripLogistics {
  const transfer = (now: TripLogistics['arrival'], next: z.infer<typeof Transfer> | undefined) => {
    if (!next) return now;
    const merged = { ...now, ...defined({ ...next, location: line(next.location) }) };
    if (merged.location !== now.location) {
      delete merged.coordinates;
      delete merged.address;
    }
    return merged;
  };

  let accommodation = current.accommodation;
  if (change.accommodation) {
    const name = line(change.accommodation.name) ?? accommodation.name;
    const renamed = name !== accommodation.name;
    const address = line(change.accommodation.address) ?? (renamed ? '' : accommodation.address);
    // a different hotel is somewhere else: its old position and place id go
    if (renamed || address !== accommodation.address) accommodation = { name, address };
  }
  return {
    arrival: transfer(current.arrival, change.arrival),
    departure: transfer(current.departure, change.departure),
    accommodation,
  };
}

/** Text of the traveler's message and of what they are answering. */
function recentWords(turn: Turn): string {
  const [previous, current] = [turn.req.messages.at(-2), turn.req.messages.at(-1)];
  return `${previous?.role === 'model' ? previous.text : ''}\n${current?.text ?? ''}`;
}

export function draftOps(turn: Turn, itinerary: Itinerary, modelOps: ModelOp[]): Draft {
  const draft: Draft = { ops: [], placements: [], problems: [] };
  const ignore = cityWords(itinerary);
  let logistics = itinerary.logistics;

  const place = (model: ModelActivity, dayNumber: number, where: string): NewActivity => {
    const activity = newActivity(model);
    const known = model.placeHandle ? turn.handles.get(model.placeHandle) : undefined;
    if (model.placeHandle && !known) {
      draft.problems.push({
        message: `${where}: placeHandle "${oneLine(model.placeHandle, 20)}" is unknown. Call lookup_places in this reply and use a handle it returns, or leave it out.`,
      });
    } else if (known && !handleFits(activity, known, ignore)) {
      draft.problems.push({
        message: `${where}: ${known.handle} is "${known.label}", but the stop is called "${activity.title}". Use the matching place or name the stop after it.`,
      });
    }
    draft.placements.push({ activity, dayNumber, known });
    return activity;
  };

  const mustKeep = (stop: Activity | undefined, where: string) => {
    if (!stop?.isMandatory || mentions(recentWords(turn), stop.title)) return;
    const message = `"${oneLine(stop.title, 80)}" is a must-visit, so it stays unless the traveler asks to drop it.`;
    draft.problems.push({ message: `${where}: ${message} Ask them first.`, shown: message });
  };

  modelOps.forEach((model, index) => {
    const where = `Operation ${index + 1} (${model.op})`;
    switch (model.op) {
      case 'add_activity': {
        const { activity, ...rest } = model;
        draft.ops.push({
          ...rest,
          activityId: newId('act'),
          activity: place(activity, rest.dayNumber, where),
        });
        return;
      }
      case 'replace_activity': {
        const stop = findStop(itinerary, model.activityId);
        mustKeep(stop?.activity, where);
        const activity = place(model.activity, stop?.day.dayNumber ?? 1, where);
        draft.ops.push({ op: model.op, activityId: model.activityId, activity });
        return;
      }
      case 'remove_activity':
        mustKeep(findStop(itinerary, model.activityId)?.activity, where);
        draft.ops.push(model);
        return;
      case 'update_activity': {
        const stop = findStop(itinerary, model.activityId)?.activity;
        const patch = patchFor(model.patch);
        const located = Boolean(stop?.place ?? stop?.coordinates);
        const movesVenue =
          (patch.location !== undefined && patch.location !== stop?.location) ||
          (patch.title !== undefined && !namesSameVenue(stop?.title ?? '', patch.title, ignore));
        if (located && movesVenue) {
          draft.problems.push({
            message: `${where}: this stop is matched to a real place. To go somewhere else use replace_activity.`,
          });
        }
        draft.ops.push({ op: model.op, activityId: model.activityId, patch });
        return;
      }
      case 'update_trip': {
        const { logistics: change, title, summary, notes, interests, preferences, ...fields } = model.patch;
        const patch: TripOpPatch = defined({
          ...fields,
          title: line(title),
          summary: clean(summary),
          notes: clean(notes),
          interests: interests?.map((i) => oneLine(withoutUrls(i), 60)).filter(Boolean),
          preferences: preferences && {
            ...preferences,
            ...defined({ dietary: preferences.dietary?.map((d) => oneLine(withoutUrls(d), 40)) }),
          },
        });
        if (change) {
          const before = logistics.accommodation;
          logistics = mergeLogistics(logistics, change);
          patch.logistics = logistics;
          if (logistics.accommodation !== before) draft.stay = logistics.accommodation;
        }
        draft.ops.push({ op: model.op, patch });
        return;
      }
      case 'update_day':
        draft.ops.push({
          op: model.op,
          dayNumber: model.dayNumber,
          patch: defined({ title: line(model.patch.title), summary: clean(model.patch.summary) }),
        });
        return;
      default:
        draft.ops.push(model);
    }
  });

  const copied = copiedFromGoogle(turn, itinerary);
  draft.ops.forEach((op, index) => {
    const where = `Operation ${index + 1} (${op.op})`;
    if (!ItineraryOpSchema.safeParse(op).success) {
      draft.problems.push({ message: `${where} is not a valid operation.` });
    }
    if (storedText(op).some(copied)) {
      draft.problems.push({
        message: `${where}: write the title and text in your own words instead of copying a name or address from a place lookup. The handle already links the place and the traveler sees its name on the card.`,
      });
    }
  });
  return draft;
}

/* Places ------------------------------------------------------------------------------------- */

/** Google names and addresses are never stored; only the id is. */
function placeRef(found: {
  provider: PlaceProviderId;
  id: string;
  name?: string;
  address?: string;
}): PlaceRef {
  return found.provider === 'google'
    ? { provider: found.provider, id: found.id }
    : (defined({
        provider: found.provider,
        id: found.id,
        name: found.name,
        address: found.address,
      }) as PlaceRef);
}

async function searchPlace(
  turn: Turn,
  query: { title: string; area: string; near?: LatLng; ignore: string[] },
  signal: AbortSignal,
): Promise<{ place: PlaceRef; coordinates: LatLng } | undefined> {
  const wanted = nameWords(query.title, query.ignore);
  // "Coffee break" or "Dinner" names no venue: any hit would be a guess
  if (wanted.length === 0) return undefined;
  const { places } = turn.deps;
  try {
    const results = await places.searchText({
      query: oneLine(`${query.title}, ${query.area}`, 200),
      near: query.near,
      limit: 3,
      signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
    });
    // without names there is nothing to compare, so only the best hit of a by-name search counts
    for (const result of results.slice(0, places.content === 'reference' ? 1 : 3)) {
      if (!result.location) continue;
      if (query.near && haversineMeters(query.near, result.location) > MAX_PLACE_METERS) continue;
      if (places.content === 'full') {
        const name = nameWords(result.name, query.ignore);
        const shared = wanted.filter((word) => name.includes(word)).length;
        if (shared === 0 || (shared * 2 < wanted.length && shared * 2 < name.length)) continue;
      }
      return { place: placeRef(result), coordinates: result.location };
    }
  } catch {
    throwIfAborted(signal);
  }
  return undefined;
}

/** Fills in `place` and `coordinates`, and reports which new stops could not be matched. */
async function attachPlaces(
  turn: Turn,
  itinerary: Itinerary,
  draft: Draft,
  signal: AbortSignal,
): Promise<string[]> {
  const ignore = cityWords(itinerary);
  const matched = await mapLimit(
    draft.placements,
    3,
    async ({ activity, dayNumber, known }) => {
      if (known) {
        return (
          known.location && { place: placeRef({ ...known, name: known.label }), coordinates: known.location }
        );
      }
      if (NOT_A_VENUE.has(activity.type)) return undefined;
      const day = itinerary.days.find((d) => d.dayNumber === dayNumber);
      const area = activity.location || day?.city || itinerary.destination;
      const near = dayCenter(day) ?? tripCenter(itinerary);
      return searchPlace(turn, { title: activity.title, area, near, ignore }, signal);
    },
    signal,
  );

  const unverified: string[] = [];
  draft.placements.forEach(({ activity }, i) => {
    const found = matched[i];
    if (found) Object.assign(activity, found);
    else if (!NOT_A_VENUE.has(activity.type)) unverified.push(activity.title);
  });

  if (draft.stay?.name) {
    const found = await searchPlace(
      turn,
      {
        title: draft.stay.name,
        area: draft.stay.address || itinerary.destination,
        near: tripCenter(itinerary),
        ignore,
      },
      signal,
    );
    // the object is shared with the logistics of the operation
    if (found) Object.assign(draft.stay, found);
  }
  return unverified;
}

/* Feasibility -------------------------------------------------------------------------------- */

/** Opening hours of the located stops on the edited days, so that the check can see closures. */
async function hoursFor(
  turn: Turn,
  itinerary: Itinerary,
  dayNumbers: number[],
  signal: AbortSignal,
): Promise<Record<string, OpeningHours | undefined>> {
  const stops = itinerary.days
    .filter((day) => dayNumbers.includes(day.dayNumber))
    .flatMap((day) => day.activities.map((activity) => ({ activity, date: day.date })))
    .filter(({ activity }) => activity.place?.provider === turn.deps.places.id)
    .slice(0, 12);

  const entries = await mapLimit(
    stops,
    3,
    async ({ activity, date }) => {
      const id = activity.place?.id ?? '';
      try {
        const details = await turn.deps.places.getDetails(id, {
          level: 'planning',
          nameHint: activity.title,
          forDate: date,
          signal: AbortSignal.any([signal, AbortSignal.timeout(6_000)]),
        });
        return [id, details?.openingHours] as const;
      } catch {
        throwIfAborted(signal);
        return [id, undefined] as const;
      }
    },
    signal,
  );
  return Object.fromEntries(entries);
}

const SEVERITY = { error: 0, warn: 1, info: 2 } as const;

function warningsAfter(
  turn: Turn,
  itinerary: Itinerary,
  dayNumbers: number[],
  hoursByPlaceId: Record<string, OpeningHours | undefined>,
) {
  const openData = hoursAreOpenData(turn.deps.places);
  const result = validateItinerary(itinerary, {
    hoursByPlaceId,
    preferences: effectivePreferences(turn.req),
    now: { date: today(turn.deps, turn.req), time: turn.req.context?.localTime ?? '00:00' },
  });
  const checked = mergeWarnings(itinerary, result);
  const found: (ActivityWarning & { stop?: string })[] = [
    ...result.trip,
    ...checked.days
      .filter((day) => dayNumbers.includes(day.dayNumber))
      .flatMap((day) =>
        day.activities.flatMap((a) => (a.warnings ?? []).map((w) => ({ ...w, stop: oneLine(a.title, 80) }))),
      ),
  ];
  return found
    .filter((w) => w.code !== 'unverified_place')
    .sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity])
    .slice(0, 8)
    .map(({ code, severity, stop, ...warning }) => ({
      ...(stop ? { stop } : {}),
      code,
      severity,
      message: modelWarning({ code, severity, ...warning }, openData),
    }));
}

/* The tool ----------------------------------------------------------------------------------- */

function refusal(problems: Problem[]): ToolResult {
  const shown = problems.find((p) => p.shown)?.shown;
  return {
    error: 'Nothing was proposed. Fix these problems and call propose_changes again, or explain them.',
    problems: problems.slice(0, 8).map((p) => p.message),
    ...(shown ? { reason: shown } : {}),
  };
}

export function proposeChangesTool(turn: Turn, itinerary: Itinerary): ChatTool {
  const dryRun = (ops: ItineraryOp[]) =>
    applyOps(itinerary, ops, { respectLocks: true, preferences: effectivePreferences(turn.req) });

  return defineTool({
    name: 'propose_changes',
    description:
      'Propose edits to the open trip for the traveler to accept or dismiss. The only way to change it. Put all related edits in one call, using the ids shown in the trip.',
    parameters: ProposalParameters,
    maxCalls: 4,
    timeoutMs: 45_000,
    fallbackLabel: 'Drafting changes to your plan',
    run: async ({ summary, rationale, ops }, { signal, emit }) => {
      const draft = draftOps(turn, itinerary, ops);
      if (draft.problems.length > 0) return refusal(draft.problems);

      const trial = dryRun(draft.ops);
      if (trial.errors.length > 0) {
        return refusal(
          trial.errors.map(({ index, message }) => {
            const op = draft.ops[index];
            const id = op && 'activityId' in op && op.op !== 'add_activity' ? ` "${op.activityId}"` : '';
            return { message: `Operation ${index + 1} (${op?.op}${id}): ${message}`, shown: message };
          }),
        );
      }
      if (trial.itinerary === itinerary) {
        return { error: 'These operations would not change anything.' };
      }

      const unverified = await attachPlaces(turn, itinerary, draft, signal);
      const after = dryRun(draft.ops);
      const hours = await hoursFor(turn, after.itinerary, after.changedDayNumbers, signal);
      throwIfAborted(signal);

      const rest = rationale ? oneLine(withoutUrls(rationale), 400) : '';
      const change: ProposedChange = ProposedChangeSchema.parse({
        id: newId('chg'),
        summary: oneLine(withoutUrls(summary), 200) || 'Changes to your plan',
        ops: draft.ops,
        ...(rest ? { rationale: rest } : {}),
      });
      turn.flags.proposed = true;
      await emit({ type: 'proposal', change });

      return {
        proposed: true,
        changeId: change.id,
        changedDays: after.changedDayNumbers,
        changes: describeOps(itinerary, change.ops).slice(0, 12),
        warningsAfter: warningsAfter(turn, after.itinerary, after.changedDayNumbers, hours),
        ...(unverified.length > 0 ? { unverified } : {}),
        note: 'Pending: the trip is unchanged until the traveler accepts this in the app. Do not say it is done.',
      };
    },
    summarize: (result) => {
      if (result.proposed === true) {
        const count = Array.isArray(result.changes) ? result.changes.length : 1;
        return count === 1 ? '1 change ready to review' : `${count} changes ready to review`;
      }
      return typeof result.reason === 'string' ? result.reason : undefined;
    },
  });
}
