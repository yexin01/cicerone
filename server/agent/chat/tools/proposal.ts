/**
 * `propose_changes`: the only way the agent edits a trip, and it edits nothing. The model writes a
 * reduced form of the edit operations (no ids of its own, places, coordinates, links or
 * verification); this turns it into real operations, dry-runs them with locks respected, attaches
 * places found through the provider and sends the traveler a proposal to accept or dismiss.
 */
import { z } from 'zod';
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
  MAX_TRIP_DAYS,
  MobilitySchema,
  PaceSchema,
  TimeSchema,
  TransferTypeSchema,
  TravelModeSchema,
  type Activity,
  type ActivityType,
  type ActivityWarning,
  type DayPlan,
  type Itinerary,
  type LatLng,
  type OpeningHours,
  type PlaceProviderId,
  type PlaceRef,
  type TripLogistics,
} from '../../../../shared/schemas.ts';
import { anySignal } from '../../../lib/abort.ts';
import { mapLimit } from '../../../lib/concurrency.ts';
import { throwIfAborted } from '../../../lib/errors.ts';
import { isNamedIn } from '../../../providers/places/nameMatch.ts';
import { LIMITS, type Limits } from '../../planner/limits.ts';
import { CITY_RADIUS_METERS } from '../../planner/areas.ts';
import { tolerate } from '../../planner/async.ts';
import { unsuitable } from '../../planner/needs.ts';
import { createResolver, type Resolver } from '../../planner/resolve.ts';
import { townOfStay } from '../../planner/stay.ts';
import { fold, isPlaceholderName, words as placeWords } from '../../planner/text.ts';
import { findStay } from '../../shared/stay.ts';
import { effectivePreferences, today } from '../prompt.ts';
import { nameWords, oneLine, words, withoutUrls } from '../text.ts';
import { endOf, findStop, hoursAreOpenData, modelWarning } from '../trip.ts';
import type { KnownPlace } from './handles.ts';
import { defineTool, type ChatTool, type ToolResult, type Turn } from './turn.ts';
import { placeOfDay } from './where.ts';

/* What the model may write ------------------------------------------------------------------- */

const Title = z.string().trim().min(1).max(200);
const Duration = z.number().int().min(5).max(1440);
const Cost = z.number().nonnegative().max(10_000_000);
const Tips = z.array(z.string().max(300)).max(5);
const Tags = z.array(z.string().max(40)).max(8);
const DayNumber = z.number().int().min(1);
const ActivityId = z.string().min(1).max(200);
const TimeChosen = z
  .boolean()
  .describe(
    'True when the traveler named this hour, or a show or tour begins then: it is kept in later edits',
  );

const ModelActivity = z.object({
  title: Title.describe('The name of the place itself when the stop is one, so that it can be found'),
  type: ActivityTypeSchema,
  description: z.string().max(2000).optional(),
  location: z.string().max(300).optional().describe('Area or address in words'),
  durationMinutes: Duration,
  time: TimeSchema.optional().describe(
    'HH:MM. Always give one for a meal or an evening out; without one a stop starts right after the one before',
  ),
  timeChosen: TimeChosen.optional(),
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
  timeChosen: TimeChosen.optional(),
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
  durationDays: z
    .number()
    .int()
    .min(1)
    .max(MAX_TRIP_DAYS)
    .optional()
    .describe('Length of the trip. Shorter removes the last days with their stops, longer adds empty days'),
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
  /** The operation it comes from, as problems name it. */
  where: string;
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
/** Verification searches per proposal; stops beyond that stay unverified. */
const MAX_SEARCHES = 12;
/** Places per proposal whose opening hours are read. */
const MAX_HOURS = 12;
/**
 * All searches together may take this long, and so may all reading of details. A map service that is
 * slow or down then costs a stop its place, not the traveler the proposal.
 */
const LOOKUPS: Limits = { ...LIMITS, verifyStageMs: 20_000 };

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

/** Scripts written without spaces: a name stands inside a run of letters there, not as a word. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const LATIN = /\p{Script=Latin}/u;

/** Whether a title names a place, in whatever spelling: "Colosseo at dawn" names the "Colosseum". */
const names = (title: string, place: string) =>
  isNamedIn(title, place) || (UNSPACED.test(place) && fold(title).includes(fold(place)));

/** A located stop keeps its place, so a new title has to go on naming it. */
function namesSameVenue(stop: Activity, title: string, ignore: string[]): boolean {
  const unnamed = (text: string) => nameWords(text, ignore).length === 0;
  if (unnamed(stop.title) && unnamed(title)) return true;
  return [stop.title, stop.place?.name ?? ''].some((place) => place !== '' && names(title, place));
}

/** Guards against attaching one place to a stop that names another. */
function handleFits(activity: NewActivity, known: KnownPlace, ignore: string[]): boolean {
  const { title, location = '' } = activity;
  const wanted = nameWords(title, ignore);
  if (wanted.length === 0) return true;
  const called = [known.label, ...known.queries];
  const there = new Set(nameWords([...called, location].join(' '), ignore));
  if (wanted.some((word) => there.has(word)) || called.some((name) => names(title, name))) return true;
  // names in two scripts cannot be compared: then the choice made stands
  return LATIN.test(title) !== LATIN.test(known.label);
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
  // one set for all places and texts: a long trip holds hundreds of thousands of words
  const ours = new Set(
    [
      ...turn.req.messages.filter((m) => m.role === 'user' && !m.isSystem).map((m) => m.text),
      ...itinerary.days.flatMap((d) => d.activities.flatMap((a) => [a.title, a.location, a.description])),
      stay.name,
      stay.address,
    ].flatMap(words),
  );
  const ourRuns = [...ours].filter((word) => UNSPACED.test(word));
  const said = (word: string) =>
    ours.has(word) || (UNSPACED.test(word) && ourRuns.some((run) => run.includes(word)));

  const phrase = (text: string) => ` ${words(text).join(' ')} `;
  const holds = (text: string, theirs: string) =>
    UNSPACED.test(theirs)
      ? text.replaceAll(' ', '').includes(theirs.replaceAll(' ', ''))
      : text.includes(theirs);

  const theirs = turn.handles.all().flatMap((place) => {
    const asked = phrase(place.queries[0] ?? '');
    return [place.label, place.address ?? ''].flatMap((text) => {
      const identifying = nameWords(text, ignore);
      const known = identifying.every((word) => said(word) || holds(asked, ` ${word} `));
      return known ? [] : [phrase(text)];
    });
  });
  return (text) => {
    const written = phrase(text);
    return theirs.some((name) => holds(written, name));
  };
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

/** Another place than before, not the same one in other words: "FCO" and "Rome Fiumicino (FCO)" are one. */
function isMoved(before: string, after: string): boolean {
  const [a, b] = [before, after].map((text) => ` ${placeWords(text).join(' ')} `) as [string, string];
  return Boolean(a.trim() && b.trim()) && !a.includes(b) && !b.includes(a);
}

type TripOpPatch = Extract<ItineraryOp, { op: 'update_trip' }>['patch'];

function mergeLogistics(
  current: TripLogistics,
  change: NonNullable<z.infer<typeof ModelTripPatch>['logistics']>,
): TripLogistics {
  const transfer = (now: TripLogistics['arrival'], next: z.infer<typeof Transfer> | undefined) => {
    if (!next) return now;
    const merged = { ...now, ...defined({ ...next, location: line(next.location) }) };
    const moved = isMoved(now.location, merged.location);
    if (moved) {
      delete merged.coordinates;
      delete merged.address;
    }
    // a flight or train number names one ride, and this is another one
    if (moved || merged.type !== now.type) delete merged.reference;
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
        message: `${where}: ${known.handle} is "${known.label}", but the stop is called "${activity.title}". Use the matching place, or put its name or the words you searched for in the title.`,
      });
    }
    draft.placements.push({ where, activity, dayNumber, known });
    return activity;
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
        const activity = place(model.activity, stop?.day.dayNumber ?? 1, where);
        draft.ops.push({ op: model.op, activityId: model.activityId, activity });
        return;
      }
      case 'update_activity': {
        const stop = findStop(itinerary, model.activityId)?.activity;
        const patch = patchFor(model.patch);
        const located = Boolean(stop?.place ?? stop?.coordinates);
        const movesVenue =
          (patch.location !== undefined && patch.location !== stop?.location) ||
          (stop && patch.title !== undefined && !namesSameVenue(stop, patch.title, ignore));
        if (located && movesVenue) {
          draft.problems.push({
            message: `${where}: this stop is matched to a real place, so its title has to keep that place's name and its location stays. To go somewhere else use replace_activity.`,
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

/** A title may say what is done at a place: "Lunch at Armando" is looked up as "Armando". */
const venueIn = (title: string) => /\sat\s+(?:the\s+)?(\p{Lu}.*)$/u.exec(title)?.[1] ?? title;

/** "Coffee break" or "Dinner in Trastevere" names no venue: any hit would be a guess. */
const isVenue = (name: string, city: string) => nameWords(name).length > 0 && !isPlaceholderName(name, city);

interface Attached {
  /** Titles of new stops that could not be matched to a place. */
  unverified: string[];
  /** New stops that do not meet what the traveler needs, and why. */
  unsuitable: string[];
  /** Opening hours read on the way, by place id. */
  hours: Record<string, OpeningHours | undefined>;
  problems: Problem[];
}

/** Fills in `place` and `coordinates` of new stops, and of a changed accommodation. */
async function attachPlaces(
  turn: Turn,
  itinerary: Itinerary,
  draft: Draft,
  resolver: Resolver,
  signal: AbortSignal,
): Promise<Attached> {
  const ignore = new Set(cityWords(itinerary).flatMap(placeWords));
  let searches = 0;

  const search = async (
    wanted: { name: string; type?: ActivityType; date?: string },
    where: string,
    center: LatLng | undefined,
  ) => {
    const found = await resolver.resolve({
      ...wanted,
      query: oneLine(`${wanted.name}, ${where}`, 200),
      area: { center, radiusMeters: CITY_RADIUS_METERS },
      ignore,
    });
    if (found.status === 'closed_permanently') return 'closed';
    // a name in another script cannot be compared, and a stop is either verified or it is not
    if (found.status !== 'matched' || found.confidence === 'ambiguous') return undefined;
    const { place, details } = found;
    return place.location && { place: placeRef(place), coordinates: place.location, details };
  };

  const find = async ({ activity, dayNumber, known }: Placement) => {
    const day = itinerary.days.find((d) => d.dayNumber === dayNumber);
    if (known) {
      const details = await resolver.details(known.id, activity.title, day?.date);
      if (details?.businessStatus === 'closed_permanently') return 'closed';
      const { location: coordinates } = known;
      return coordinates && { place: placeRef({ ...known, name: known.label }), coordinates, details };
    }
    const { type, location } = activity;
    const name = venueIn(activity.title);
    const city = day?.city ?? itinerary.destination;
    if (NOT_A_VENUE.has(type) || !isVenue(name, city) || searches >= MAX_SEARCHES) return undefined;
    searches += 1;
    const around = await placeOfDay(turn, day, signal);
    return search({ name, type, date: day?.date }, location || city, around?.location);
  };

  const attachStay = async (stay: TripLogistics['accommodation']) => {
    const found = await findStay(turn.deps, stay, {
      destination: townOfStay(itinerary),
      near: itinerary.center,
      signal: anySignal([signal, AbortSignal.timeout(LOOKUPS.verifyStageMs)]),
    });
    // the object is shared with the logistics of the operation
    if (found) {
      const place = found.place && placeRef(found.place);
      Object.assign(stay, { coordinates: found.location, ...(place ? { place } : {}) });
    }
  };

  await resolver.prefetch(draft.placements.flatMap(({ known }) => known?.id ?? []));
  const [matches] = await Promise.all([
    mapLimit(draft.placements, 3, find, signal),
    draft.stay ? attachStay(draft.stay) : undefined,
  ]);

  const attached: Attached = { unverified: [], unsuitable: [], hours: {}, problems: [] };
  const preferences = effectivePreferences(turn.req);
  draft.placements.forEach(({ activity, where }, i) => {
    const match = matches[i];
    if (match === 'closed') {
      attached.problems.push({
        message: `${where}: "${activity.title}" has closed for good. Suggest another place.`,
        shown: `${activity.title} has closed for good.`,
      });
    } else if (match) {
      Object.assign(activity, { place: match.place, coordinates: match.coordinates });
      attached.hours[match.place.id] = match.details?.openingHours;
      const flaw = unsuitable(preferences, activity.type, match.details);
      if (flaw) attached.unsuitable.push(`${activity.title}: ${flaw}`);
    } else if (!NOT_A_VENUE.has(activity.type)) {
      attached.unverified.push(activity.title);
    }
  });
  return attached;
}

/* Feasibility -------------------------------------------------------------------------------- */

interface Visit {
  activity: Activity;
  date: string;
}

/** The stops a change adds or puts at another time. What is known of the hours of the others still holds. */
function newVisits(before: Itinerary, after: Itinerary): Visit[] {
  const visits = ({ days }: Itinerary): Visit[] =>
    days.flatMap(({ date, activities }) => activities.map((activity) => ({ activity, date })));
  const key = ({ activity: { id, place, time, durationMinutes }, date }: Visit) =>
    JSON.stringify([id, place?.id, date, time, durationMinutes]);
  const known = new Set(visits(before).map(key));
  return visits(after).filter((visit) => !known.has(key(visit)));
}

/** Their opening hours, so that the check can see closures. */
async function hoursFor(
  turn: Turn,
  visits: Visit[],
  read: Attached['hours'],
  resolver: Resolver,
  signal: AbortSignal,
): Promise<Attached['hours']> {
  const unread = visits
    .filter(
      ({ activity: { place } }) => place?.provider === turn.deps.places.id && !Object.hasOwn(read, place.id),
    )
    .slice(0, Math.max(0, MAX_HOURS - Object.keys(read).length));

  await resolver.prefetch(unread.flatMap(({ activity: { place } }) => place?.id ?? []));
  const entries = await mapLimit(
    unread,
    3,
    async ({ activity: { place, title }, date }) => {
      const id = place?.id ?? '';
      return [id, (await resolver.details(id, title, date))?.openingHours] as const;
    },
    signal,
  );
  return { ...read, ...Object.fromEntries(entries) };
}

interface Checked {
  /** Said of the trip as a whole. */
  trip: ActivityWarning[];
  /** The days, their stops with what was found. */
  days: DayPlan[];
}

function check(turn: Turn, itinerary: Itinerary, hoursByPlaceId: Attached['hours']): Checked {
  const result = validateItinerary(itinerary, {
    hoursByPlaceId,
    preferences: effectivePreferences(turn.req),
    now: { date: today(turn.deps, turn.req), time: turn.req.context?.localTime ?? '00:00' },
  });
  return { trip: result.trip, days: mergeWarnings(itinerary, result).days };
}

const isShut = ({ warnings }: Activity) =>
  warnings?.some((w) => w.code === 'closed' && w.severity === 'error') ?? false;

/** The stops a change itself puts at closed doors. */
function shutBy(before: Itinerary, { days }: Checked, visits: Visit[]): Activity[] {
  const stops = (list: readonly DayPlan[]) => list.flatMap((day) => day.activities);
  const already = new Set(stops(before.days).flatMap((a) => (isShut(a) ? a.id : [])));
  const placed = new Set(visits.map(({ activity }) => activity.id));
  return stops(days).filter((a) => isShut(a) && placed.has(a.id) && !already.has(a.id));
}

const SEVERITY = { error: 0, warn: 1, info: 2 } as const;

function warningsAfter(turn: Turn, { trip, days }: Checked, dayNumbers: number[], visits: Visit[]) {
  const openData = hoursAreOpenData(turn.deps.places);
  const checkedNow = new Set(visits.map(({ activity }) => activity.id));
  const found: (ActivityWarning & { stop?: string })[] = [
    ...trip,
    ...days
      .filter((day) => dayNumbers.includes(day.dayNumber))
      .flatMap((day) =>
        day.activities.flatMap((a) =>
          (a.warnings ?? [])
            // nobody looked up the hours of the others just now
            .filter((w) => w.code !== 'hours_unknown' || checkedNow.has(a.id))
            .map((w) => ({ ...w, stop: oneLine(a.title, 80) })),
        ),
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

/** Days the model is shown as they would be. */
const MAX_DAYS_SHOWN = 3;

/** What the change comes to, so that the model can say when things are without working it out itself. */
const scheduleAfter = ({ days }: Itinerary, changed: readonly number[]) =>
  days
    .filter((day) => changed.includes(day.dayNumber))
    .slice(0, MAX_DAYS_SHOWN)
    .map((day) => ({
      day: day.dayNumber,
      stops: day.activities.map((a) => `${a.time}-${endOf(a)} ${oneLine(a.title, 80)}`),
    }));

/* The tool ----------------------------------------------------------------------------------- */

/** How long the card waits for the opening hours. The open map answers for one place a second. */
const HOURS_FIRST_MS = 5_000;
/** How often in one reply the model is asked for a better time before the traveler sees the change. */
const MAX_SECOND_THOUGHTS = 2;

/** The answer to a change that sends the traveler to closed doors. */
function shutDoors(turn: Turn, shut: Activity[]): ToolResult {
  const openData = hoursAreOpenData(turn.deps.places);
  return {
    error:
      'The traveler has not been shown this change: it puts stops where they are closed. Propose another time, day or place if there is one. If there is none, or the traveler wants it all the same, call propose_changes again with the same edits and say so.',
    closed: shut
      .slice(0, 8)
      .flatMap(({ title, warnings = [] }) =>
        warnings
          .filter((w) => w.code === 'closed')
          .map((w) => ({ stop: oneLine(title, 80), message: modelWarning(w, openData) })),
      ),
    reason: `${oneLine(shut[0]?.title ?? '', 80)} is closed then.`,
  };
}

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
  /** The edits the model was asked to think over. The same ones again are meant. */
  const thoughtOver = new Set<string>();

  return defineTool({
    name: 'propose_changes',
    description:
      'Propose edits to the open trip for the traveler to accept or dismiss. The only way to change it. Put all related edits in one call, using the ids shown in the trip. It times the changed days anew, with the travel between stops, checks the opening hours, finds the places you name, and answers with the new schedule and what does not fit. Days are added and removed only at the end of the trip, with durationDays.',
    parameters: ProposalParameters,
    maxCalls: 4,
    lookup: false,
    // more than all lookups together may take, so that no card is followed by a failure
    timeoutMs: 50_000,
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

      const resolver = createResolver(turn.deps, { limits: LOOKUPS, signal });
      const attached = await attachPlaces(turn, itinerary, draft, resolver, signal);
      if (attached.problems.length > 0) return refusal(attached.problems);

      const { itinerary: edited, changedDayNumbers } = dryRun(draft.ops);
      const visits = newVisits(itinerary, edited);
      const reading = hoursFor(turn, visits, attached.hours, resolver, signal);
      // a slow map does not hold the card up: what it says later still reaches the model
      const early = await tolerate(() => reading, undefined, HOURS_FIRST_MS, signal);
      throwIfAborted(signal);

      const edits = JSON.stringify(ops);
      if (early && !thoughtOver.has(edits) && thoughtOver.size < MAX_SECOND_THOUGHTS) {
        const shut = shutBy(itinerary, check(turn, edited, early), visits);
        if (shut.length > 0) {
          thoughtOver.add(edits);
          return { ...shutDoors(turn, shut), newSchedule: scheduleAfter(edited, changedDayNumbers) };
        }
      }

      const rest = rationale ? oneLine(withoutUrls(rationale), 400) : '';
      const change: ProposedChange = ProposedChangeSchema.parse({
        id: newId('chg'),
        summary: oneLine(withoutUrls(summary), 200) || 'Changes to your plan',
        ops: draft.ops,
        ...(rest ? { rationale: rest } : {}),
      });
      turn.flags.proposed = true;
      await emit({ type: 'proposal', change });

      const checked = check(turn, edited, await reading);
      return {
        proposed: true,
        changeId: change.id,
        changedDays: changedDayNumbers,
        changes: describeOps(itinerary, change.ops).slice(0, 12),
        newSchedule: scheduleAfter(edited, changedDayNumbers),
        warningsAfter: warningsAfter(turn, checked, changedDayNumbers, visits),
        ...(attached.unverified.length > 0 ? { unverified: attached.unverified } : {}),
        ...(attached.unsuitable.length > 0 ? { notWhatTheTravelerNeeds: attached.unsuitable } : {}),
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
