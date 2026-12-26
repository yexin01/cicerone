/**
 * Turns drafted stops into activities that are checked against real places: confirms each one,
 * leaves out what is closed for good, elsewhere, repeated or not a place, and makes sure every
 * must-visit is in the plan.
 */
import {
  centroid,
  checkOpen,
  haversineMeters,
  isForTheEvening,
  parseTime,
} from '../../../shared/engine/index.ts';
import type {
  Activity,
  DayPlan,
  LatLng,
  OpeningHours,
  PlaceDetails,
  PlaceSummary,
  TravelPreferences,
} from '../../../shared/schemas.ts';
import { createQueue, mapLimit } from '../../lib/concurrency.ts';
import { DAY_TRIP_METERS, unplaced, type Destination, type FindArea } from './areas.ts';
import { stageClock } from './async.ts';
import { planningWindow, type TripRequest } from './context.ts';
import type { DraftDay } from './draft.ts';
import type { Unconfirmed } from './judge.ts';
import { CAPS } from './limits.ts';
import type { StopType } from './llmSchemas.ts';
import {
  kindWords,
  tripStopFinder,
  type FindStop,
  type Resolution,
  type Resolver,
  type Whereabouts,
} from './resolve.ts';
import { byDay, holdFor, latestEnd, onTimeline, slotOf, type Slot } from './schedule.ts';
import { proposedActivity, withPlace, type PlanMoney, type Proposal } from './stops.ts';
import { includesPlaceName, includesTown, isPlaceholderName, nameKey, words } from './text.ts';

/** A must-visit, looked up before the model is asked anything. */
export interface Wish {
  name: string;
  resolution: Resolution;
}

/** Looks up a drafted stop; asked again for the same one, it gives the same answer. */
export type LookUpStop = (stop: Proposal, day: DraftDay) => Promise<Resolution>;

/**
 * The lookups of a run, a few at a time, whoever asks for them. A stop can be asked for as soon as its
 * day is drafted, long before anybody needs the answer.
 */
export function createStopLookup(findStop: FindStop, signal: AbortSignal): LookUpStop {
  const queue = createQueue({ concurrency: CAPS.lookupConcurrency, minIntervalMs: 0 });
  const answers = new Map<Proposal, Promise<Resolution>>();
  return (stop, day) => {
    const known = answers.get(stop);
    if (known) return known;
    const answer = queue.run(() => findStop(stop, day), signal);
    // whoever needs the answer hears of a failure; a run that ends before does not
    answer.catch(() => undefined);
    answers.set(stop, answer);
    return answer;
  };
}

export interface AssembleContext {
  request: TripRequest;
  destination: Destination;
  resolver: Resolver;
  findArea: FindArea;
  /** What the traveler's imports say about which place is meant. */
  pinned: Whereabouts['pinned'];
  findStop: FindStop;
  lookUp: LookUpStop;
  money: PlanMoney;
  signal: AbortSignal;
  /** Called as drafted stops come back from the places service. */
  onChecked?: (done: number, total: number) => Promise<void>;
}

export interface Assembled {
  days: DayPlan[];
  slots: Map<string, Slot>;
  holds: Map<string, number>;
  hours: Record<string, OpeningHours>;
  unconfirmed: Map<string, Unconfirmed>;
  /** Ids of must-visit stops. */
  keep: Set<string>;
  notes: string[];
  /** Where the stops were found, and how to look for more of them. */
  destination: Destination;
  findStop: FindStop;
}

/** Words every place in the area shares, which therefore identify none of them. */
export const areaWords = (request: TripRequest, city = '') =>
  new Set([...words(request.destination), ...words(city)]);

/**
 * Checks the places the traveler must see, in each part of the destination until one has them. What
 * there is no time for is looked up with the drafted stops.
 */
export async function findWishes(ctx: AssembleContext, ms: number): Promise<Wish[]> {
  const { request, destination, findStop, signal } = ctx;
  const cities = destination.places.length > 0 ? destination.places : [destination];
  const clock = stageClock(ms);
  return mapLimit(
    request.mustVisit,
    CAPS.lookupConcurrency,
    async (name) => {
      let resolution: Resolution | undefined;
      for (const { name: city } of cities) {
        if (clock.expired()) break;
        const found = await findStop(
          { name, query: `${name}, ${city}` },
          { city, date: request.input.startDate },
        );
        if (!resolution || found.status !== 'not_found') resolution = found;
        if (found.status !== 'not_found' && found.status !== 'elsewhere') break;
      }
      return { name, resolution: resolution ?? { status: 'failed' } };
    },
    signal,
  );
}

const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/**
 * With no geocoder to say where the destination is, the stops themselves do: one far from the rest
 * of its city is somewhere else.
 */
function withoutStrays<T extends { day: DraftDay; resolution: Resolution }>(lookups: T[]): T[] {
  const position = ({ resolution }: T) =>
    resolution.status === 'matched' ? resolution.place.location : undefined;
  const middles = new Map<string, LatLng>();
  for (const city of new Set(lookups.map((l) => l.day.city))) {
    const points = lookups.flatMap((l) => (l.day.city === city ? (position(l) ?? []) : []));
    // two places cannot say which of them is the odd one
    if (points.length < 3) continue;
    middles.set(city, { lat: median(points.map((p) => p.lat)), lng: median(points.map((p) => p.lng)) });
  }
  return lookups.map((lookup) => {
    const point = position(lookup);
    const middle = middles.get(lookup.day.city);
    return point && middle && haversineMeters(point, middle) > DAY_TRIP_METERS
      ? { ...lookup, resolution: { status: 'elsewhere' } }
      : lookup;
  });
}

/** What the types of a place make of it; the first that fits counts. */
const KINDS: [StopType, RegExp][] = [
  ['culture', kindWords('museum|gallery|church|temple|shrine|castle|palace|monument|theat(?:er|re)')],
  // somewhere to look around, though people eat there too
  ['shopping', kindWords('market|marketplace|bazaar')],
  ['nightlife', kindWords('night_club|nightclub|bar|pub')],
  ['food', kindWords('restaurant|cafe|coffee|food|bakery')],
  ['leisure', kindWords('bath|spa|sauna|hot_spring|(?:theme|amusement|water)_park|zoo|aquarium')],
  ['nature', kindWords('park|viewpoint|natural|garden|beach')],
  ['shopping', kindWords('shopping|store|shop|mall')],
];

function kindOfPlace(place: PlaceSummary | undefined): StopType {
  const kindOf = (types: readonly string[]) =>
    KINDS.find(([, words]) => types.some((t) => words.test(t)))?.[0];
  return (place?.primaryType && kindOf([place.primaryType])) || kindOf(place?.types ?? []) || 'culture';
}

const SNACKS = kindWords('cafe|coffee|tea|bakery|ice_cream|dessert');

/** Somewhere for a coffee or an ice cream, and not for lunch or dinner. */
const isSnackBar = ({ primaryType, types = [] }: PlaceSummary) =>
  primaryType ? SNACKS.test(primaryType) : types.some((t) => SNACKS.test(t)) && !types.includes('restaurant');

/** Why a real place still cannot go into this traveler's plan. */
export function unsuitable(
  preferences: TravelPreferences,
  proposal: Proposal,
  details: PlaceDetails | null,
): string | undefined {
  if (
    preferences.mobility === 'wheelchair' &&
    details?.accessibility?.wheelchairAccessibleEntrance === false
  ) {
    return 'no wheelchair-accessible entrance';
  }
  const meatless = preferences.dietary?.some((d) => d === 'vegetarian' || d === 'vegan');
  if (meatless && proposal.type === 'food' && details?.attributes?.['servesVegetarianFood'] === false) {
    return 'no vegetarian food';
  }
  return undefined;
}

export async function assembleDays(
  ctx: AssembleContext,
  drafted: DraftDay[],
  wishes: Wish[],
): Promise<Assembled> {
  const { request, resolver, findArea, money, signal } = ctx;
  let { destination, findStop, lookUp } = ctx;
  const notes: string[] = [];
  /** Stops left out, grouped by why, so that the summary stays short. */
  const dropped = new Map<string, Set<string>>();
  const leaveOut = (name: string, why: string) =>
    dropped.set(why, (dropped.get(why) ?? new Set<string>()).add(name));

  const proposals = drafted.flatMap((day) => day.stops.map((proposal) => ({ day, proposal })));
  const lookAll = (progress?: AssembleContext['onChecked']) => {
    let done = 0;
    return Promise.all(
      proposals.map(async ({ day, proposal }) => {
        const resolution = await lookUp(proposal, day);
        await progress?.(++done, proposals.length);
        return { day, proposal, resolution };
      }),
    );
  };
  let lookups = await lookAll(ctx.onChecked);
  const statuses = new Set(lookups.map((l) => l.resolution.status));
  const nothingThere = statuses.has('elsewhere') || statuses.has('not_found');
  if (!destination.picked && destination.sure && nothingThere && !statuses.has('matched')) {
    // the map may know another place by the name the traveler typed: go by the cities the plan names
    destination = unplaced(destination);
    findStop = tripStopFinder(resolver, findArea, destination, ctx.pinned);
    lookUp = createStopLookup(findStop, signal);
    lookups = await lookAll();
  }

  const out: Assembled = {
    days: [],
    slots: new Map(),
    holds: new Map(),
    hours: {},
    unconfirmed: new Map(),
    keep: new Set(),
    notes,
    destination,
    findStop,
  };

  const checked = destination.sure || destination.center ? lookups : withoutStrays(lookups);
  const numbers = drafted.map((day) => day.dayNumber);
  /** Whether it is open by then, and over before the day is. */
  const worksInTheEvening = (stop: Activity, day: DraftDay, hours?: OpeningHours) => {
    const start = parseTime(stop.time);
    const window = planningWindow(request, day, numbers);
    const { status } = checkOpen(hours, day.date, start, stop.durationMinutes);
    const inTime = start + stop.durationMinutes <= latestEnd(stop, window);
    return inTime && status !== 'closed' && status !== 'partial';
  };
  let counter = 0;
  const seenPlaces = new Set<string>();
  const seenNames = new Set<string>();

  /** Adds the stop to the list, unless it must be left out; returns it when added. */
  function add(
    list: Activity[],
    day: DraftDay,
    proposal: Proposal,
    resolution: Resolution,
    required: boolean,
  ): Activity | undefined {
    const { name } = proposal;
    if (resolution.status === 'closed_permanently') {
      leaveOut(name, 'closed for good');
      return undefined;
    }
    if (resolution.status === 'elsewhere') {
      leaveOut(name, `not in ${day.city}`);
      return undefined;
    }
    const at = 'at' in resolution ? resolution.at : undefined;
    if (resolution.status === 'not_found' && !at && !required && isPlaceholderName(name, day.city)) {
      leaveOut(name, 'not a specific place');
      return undefined;
    }
    const matched = resolution.status === 'matched' ? resolution : undefined;
    if ((matched && seenPlaces.has(matched.place.id)) || seenNames.has(nameKey(name))) return undefined;
    const reason = matched && unsuitable(request.preferences, proposal, matched.details);
    if (reason && !required) {
      leaveOut(name, reason);
      return undefined;
    }
    if (reason) notes.push(`Check ${name} before you go: ${reason}.`);

    const id = `act-${++counter}`;
    const fallbackStart = 9 * 60 + list.length * 150;
    let activity = proposedActivity(proposal, id, day.city, fallbackStart, money);
    if (matched) {
      activity = withPlace(activity, matched);
      seenPlaces.add(matched.place.id);
      const hours = matched.details?.openingHours;
      if (hours) out.hours[matched.place.id] = hours;
      if (matched.confidence === 'ambiguous') out.unconfirmed.set(id, 'ambiguous');
    } else {
      if (at) activity = { ...activity, coordinates: at };
      out.unconfirmed.set(id, resolution.status === 'failed' ? 'failed' : 'not_found');
    }
    seenNames.add(nameKey(name));

    // without a stated time, the first meal of a day is lunch and the next one dinner
    let proposed = proposal.start;
    if (proposed === undefined && proposal.type === 'food') {
      const meals = list.filter((a) => a.type === 'food').length;
      proposed = meals === 0 ? 12 * 60 + 30 : 19 * 60 + 30;
      activity = { ...activity, time: meals === 0 ? '12:30' : '19:30' };
    }
    if (isForTheEvening(activity) && !worksInTheEvening(activity, day, matched?.details?.openingHours)) {
      activity = byDay(activity);
    }
    const slot = slotOf(activity, proposed);
    out.slots.set(id, slot);
    const hold = holdFor(slot, proposed);
    if (hold !== undefined) out.holds.set(id, hold);
    list.push(activity);
    return activity;
  }

  out.days = drafted.map((day) => {
    const own = checked.filter((l) => l.day === day);
    // stops without a time keep the model's order; a late-night one comes after the evening
    if (own.every((l) => l.proposal.start !== undefined)) {
      const at = ({ proposal }: (typeof own)[number]) => onTimeline(proposal.type, proposal.start ?? 0);
      own.sort((a, b) => at(a) - at(b));
    }
    const activities: Activity[] = [];
    for (const { proposal, resolution } of own) add(activities, day, proposal, resolution, false);
    return {
      date: day.date,
      dayNumber: day.dayNumber,
      title: day.title,
      ...(day.summary ? { summary: day.summary } : {}),
      city: day.city,
      activities,
    };
  });

  addMissingWishes(ctx, drafted, out, wishes, add, leaveOut);
  for (const [why, all] of dropped) {
    // a stop left out of one day may have found its place on another
    const names = [...all].filter((name) => !seenNames.has(nameKey(name)));
    if (names.length === 0) continue;
    notes.push(`Left out ${listed(names, NAMED_IN_A_NOTE)} (${why}).`);
  }
  return out;
}

const NAMED_IN_A_NOTE = 3;

export const listed = (names: readonly string[], most: number) =>
  `${names.slice(0, most).join(', ')}${names.length > most ? ` and ${names.length - most} more` : ''}`;

const allStops = (days: DayPlan[]) => days.flatMap((d) => d.activities);

const EVENING_SLOTS: ReadonlySet<Slot | undefined> = new Set(['evening', 'dinner', 'night']);

type AddStop = (
  list: Activity[],
  day: DraftDay,
  proposal: Proposal,
  resolution: Resolution,
  required: boolean,
) => Activity | undefined;

function plannedStop(out: Assembled, wish: Wish, ignore: ReadonlySet<string>): Activity | undefined {
  const placeId = wish.resolution.status === 'matched' ? wish.resolution.place.id : undefined;
  const all = allStops(out.days);
  return (
    all.find((a) => placeId !== undefined && a.place?.id === placeId) ??
    all.find((a) => [a.title, a.place?.name].some((n) => n && includesPlaceName(n, wish.name, ignore)))
  );
}

/**
 * Whether a must-visit is a town the trip goes to anyway: "Uffizi Gallery, Florence" reads as two
 * wishes, and Florence is no stop of a day in Florence.
 */
function visitsTown(out: Assembled, { name, resolution }: Wish): boolean {
  if (out.days.some((day) => includesTown(day.city ?? '', name))) return true;
  const place = resolution.status === 'matched' ? resolution.place : undefined;
  const isTown = !place || place.types?.some((type) => type === 'locality' || type.startsWith('place='));
  return isTown === true && allStops(out.days).some((a) => a.place && includesTown(a.location, name));
}

/** The day a missing must-visit fits best: with time to spare, close to what is planned. */
function chooseDay(ctx: AssembleContext, out: Assembled, point: LatLng | undefined): number | undefined {
  const { request } = ctx;
  const numbers = out.days.map((d) => d.dayNumber);
  const days = out.days.map((day, i) => {
    const window = planningWindow(request, day, numbers);
    const middle = centroid(day.activities.flatMap((a) => (a.coordinates ? [a.coordinates] : [])));
    const meters = point && middle ? haversineMeters(point, middle) : 3_000;
    const free = window.end - window.start - day.activities.reduce((sum, a) => sum + a.durationMinutes, 0);
    const score = meters / 1000 + day.activities.length * 2 + (free < 120 ? 50 : 0);
    return { i, meters, score };
  });
  // further than that it cannot be reached and seen in one day
  const near = days.filter(({ meters }) => meters <= DAY_TRIP_METERS);
  return near.sort((a, b) => a.score - b.score)[0]?.i;
}

interface Table {
  /** Index of the day. */
  at: number;
  start: number;
  /** The meal that was planned for then. */
  instead?: Activity;
}

const MEAL_MINUTES = 75;
const MEALS = [
  ['dinner', 19 * 60 + 30],
  ['lunch', 13 * 60],
] as const;

/**
 * Where a restaurant the traveler asked for comes in: as a dinner, or else a lunch, on the nearest day
 * on which it is open then, in place of the one that was drafted.
 */
function tableAt(
  { request }: AssembleContext,
  out: Assembled,
  { place, details }: Extract<Resolution, { status: 'matched' }>,
): Table | undefined {
  const numbers = out.days.map((d) => d.dayNumber);
  const tables = out.days.flatMap((day, at) => {
    const middle = centroid(day.activities.flatMap((a) => (a.coordinates ? [a.coordinates] : [])));
    const meters = place.location && middle ? haversineMeters(place.location, middle) : 3_000;
    const { start: from, end, evening = end } = planningWindow(request, day, numbers);
    return MEALS.flatMap(([slot, usual], i) => {
      const instead = day.activities.find((a) => out.slots.get(a.id) === slot);
      const start = instead ? parseTime(instead.time) : usual;
      const inTime = start >= from && start + MEAL_MINUTES <= evening;
      if (!inTime || meters > DAY_TRIP_METERS || (instead && out.keep.has(instead.id))) return [];
      const { status } = checkOpen(details?.openingHours, day.date, start, MEAL_MINUTES);
      return [{ at, start, instead, score: (status === 'closed' ? 100 : 0) + 2 * i + meters / 1000 }];
    });
  });
  return tables.sort((a, b) => a.score - b.score)[0];
}

function addMissingWishes(
  ctx: AssembleContext,
  drafted: DraftDay[],
  out: Assembled,
  wishes: Wish[],
  add: AddStop,
  leaveOut: (name: string, why: string) => void,
): void {
  const { request } = ctx;
  const ignore = areaWords(request);
  // what is planned already is not given up for one that is not
  for (const wish of wishes) {
    const stop = plannedStop(out, wish, ignore);
    if (stop) out.keep.add(stop.id);
  }

  for (const wish of wishes) {
    let stop = plannedStop(out, wish, ignore);
    if (!stop) {
      if (visitsTown(out, wish)) continue;
      const { resolution } = wish;
      const place = resolution.status === 'matched' ? resolution.place : undefined;
      const type = kindOfPlace(place);
      const snack = place !== undefined && type === 'food' && isSnackBar(place);
      const table =
        resolution.status === 'matched' && type === 'food' && !snack
          ? tableAt(ctx, out, resolution)
          : undefined;
      const at = table?.at ?? chooseDay(ctx, out, place?.location);
      if (at === undefined) {
        leaveOut(wish.name, 'too far from the rest of the trip');
        continue;
      }
      const day = out.days[at] as DayPlan;
      const list = day.activities.filter((a) => a !== table?.instead);
      stop = add(
        list,
        drafted[at] as DraftDay,
        {
          name: wish.name,
          query: wish.name,
          type,
          start: table?.start ?? (snack ? 16 * 60 : undefined),
          durationMinutes: snack ? 45 : type === 'food' ? MEAL_MINUTES : 90,
          indoor: type !== 'nature',
          mustBook: false,
          why: 'You asked to see it.',
          description: '',
          tags: [],
          tips: [],
          priceNote: '',
        },
        resolution,
        true,
      );
      if (!stop) continue;
      if (table?.instead) out.notes.push(`Left out ${table.instead.title} to eat at ${wish.name}.`);
      list.pop();
      // before the evening, so the repair pass starts from a sensible order
      const next = list.findIndex((a) =>
        table ? parseTime(a.time) > table.start : EVENING_SLOTS.has(out.slots.get(a.id)),
      );
      list.splice(next < 0 ? list.length : next, 0, stop);
      out.days[at] = { ...day, activities: list };
    }
    const id = stop.id;
    out.keep.add(id);
    out.days = out.days.map((d) => ({
      ...d,
      activities: d.activities.map((a) => (a.id === id ? { ...a, isMandatory: true } : a)),
    }));
  }

  const { overlooked } = request;
  const missing = (name: string) =>
    !wishes.some((wish) => nameKey(wish.name) === nameKey(name)) &&
    !plannedStop(out, { name, resolution: { status: 'not_found' } }, ignore);
  const moreToSee = overlooked.mustVisit.filter(missing);
  if (moreToSee.length > 0) {
    out.notes.push(`More places to see than this trip has room for. Not planned: ${listed(moreToSee, 8)}.`);
  }
  const imported = [...request.wishlist.map((place) => place.name), ...overlooked.wishlist].filter(missing);
  if (imported.length > 0) {
    out.notes.push(`From your imports, not in this plan: ${listed(imported, 8)}.`);
  }
}
