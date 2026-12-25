/**
 * Turns drafted stops into activities that are checked against real places: confirms each one,
 * leaves out what is closed for good, elsewhere, repeated or not a place, and makes sure every
 * must-visit is in the plan.
 */
import { centroid, haversineMeters } from '../../../shared/engine/index.ts';
import type {
  Activity,
  DayPlan,
  LatLng,
  OpeningHours,
  PlaceDetails,
  TravelPreferences,
} from '../../../shared/schemas.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import type { AppDeps } from '../../types.ts';
import { tolerate } from './async.ts';
import { travelDayWindow, type TripRequest, type WishedPlace } from './context.ts';
import type { DraftDay } from './draft.ts';
import type { Unconfirmed } from './judge.ts';
import { CAPS, type Limits } from './limits.ts';
import type { StopType } from './llmSchemas.ts';
import { CITY_RADIUS_METERS, type Area, type Research } from './research.ts';
import type { Resolution, Resolver } from './resolve.ts';
import { holdFor, onTimeline, slotOf, type Slot } from './schedule.ts';
import { proposedActivity, withPlace, type PlanMoney, type Proposal } from './stops.ts';
import { includesPlaceName, isPlaceholderName, nameKey, words } from './text.ts';

export interface Wish {
  name: string;
  /** A must-visit, as opposed to a place found in the traveler's imports. */
  required: boolean;
  resolution: Resolution;
}

export interface AssembleContext {
  deps: AppDeps;
  request: TripRequest;
  research: Research;
  resolver: Resolver;
  money: PlanMoney;
  limits: Limits;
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
}

/** Words every place in the area shares, which therefore identify none of them. */
export const areaWords = (request: TripRequest, city = '') =>
  new Set([...words(request.destination), ...words(city)]);

/** Checks the places the traveler named before the model is asked anything. */
export async function findWishes(ctx: AssembleContext): Promise<Wish[]> {
  const { request, research, resolver, signal } = ctx;
  const required = new Set(request.mustVisit.map(nameKey));
  const imported: WishedPlace[] = request.wishlist.filter((p) => !required.has(nameKey(p.name)));
  const asked = [
    ...request.mustVisit.map((name) => ({ name, city: undefined as string | undefined, required: true })),
    ...imported.map(({ name, city }) => ({ name, city, required: false })),
  ];
  return mapLimit(
    asked,
    CAPS.lookupConcurrency,
    async ({ name, city, required: isRequired }) => ({
      name,
      required: isRequired,
      resolution: await resolver.resolve({
        name,
        query: [name, city ?? request.destination].join(', '),
        area: research,
        date: request.input.startDate,
        ignore: areaWords(request),
      }),
    }),
    signal,
  );
}

/** Where to look for a day's stops. Only a destination as wide as a country needs its cities found. */
function createAreas(ctx: AssembleContext) {
  const { deps, request, research, limits, signal } = ctx;
  const cache = new Map<string, Promise<Area>>();
  return (city: string): Promise<Area> => {
    if (!research.wide || nameKey(city) === nameKey(request.destination)) return Promise.resolve(research);
    let area = cache.get(nameKey(city));
    if (!area) {
      area = tolerate(
        (s) => deps.geocoding.geocode({ query: `${city}, ${request.destination}`, limit: 1, signal: s }),
        [],
        limits.lookupMs,
        signal,
      ).then(([found]): Area =>
        found &&
        (!research.center || haversineMeters(research.center, found.location) <= research.radiusMeters)
          ? { center: found.location, radiusMeters: CITY_RADIUS_METERS, countryCode: research.countryCode }
          : research,
      );
      cache.set(nameKey(city), area);
    }
    return area;
  };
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
    return point && middle && haversineMeters(point, middle) > CITY_RADIUS_METERS
      ? { ...lookup, resolution: { status: 'elsewhere' } }
      : lookup;
  });
}

const kindOfPlace = (types: readonly string[] = []): StopType => {
  const has = (...wanted: string[]) => types.some((t) => wanted.some((w) => t.includes(w)));
  if (has('night_club', 'bar', 'pub')) return 'nightlife';
  if (has('restaurant', 'cafe', 'food', 'bakery')) return 'food';
  if (has('park', 'viewpoint', 'natural', 'garden', 'beach')) return 'nature';
  if (has('shopping', 'market', 'store', 'shop')) return 'shopping';
  return 'culture';
};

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
  const { request, resolver, money, signal } = ctx;
  const areaFor = createAreas(ctx);
  const notes: string[] = [];
  /** Stops left out, grouped by why, so that the summary stays short. */
  const dropped = new Map<string, string[]>();
  const leaveOut = (name: string, why: string) => dropped.set(why, [...(dropped.get(why) ?? []), name]);
  const out: Assembled = {
    days: [],
    slots: new Map(),
    holds: new Map(),
    hours: {},
    unconfirmed: new Map(),
    keep: new Set(),
    notes,
  };

  const proposals = drafted.flatMap((day) => day.stops.map((proposal) => ({ day, proposal })));
  let done = 0;
  const lookups = await mapLimit(
    proposals,
    CAPS.lookupConcurrency,
    async ({ day, proposal }) => {
      const resolution = await resolver.resolve({
        name: proposal.name,
        query: proposal.query,
        type: proposal.type,
        area: await areaFor(day.city),
        date: day.date,
        ignore: areaWords(request, day.city),
      });
      await ctx.onChecked?.(++done, proposals.length);
      return { day, proposal, resolution };
    },
    signal,
  );

  const checked = ctx.research.center ? lookups : withoutStrays(lookups);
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
    if (resolution.status === 'not_found' && !required && isPlaceholderName(name, day.city)) {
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
    const slot = slotOf(activity.type, proposed);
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

  addMissingWishes(ctx, drafted, out, wishes, add);
  for (const [why, names] of dropped) {
    const more = names.length > NAMED_IN_A_NOTE ? ` and ${names.length - NAMED_IN_A_NOTE} more` : '';
    notes.push(`Left out ${names.slice(0, NAMED_IN_A_NOTE).join(', ')}${more} (${why}).`);
  }
  return out;
}

const NAMED_IN_A_NOTE = 3;

type AddStop = (
  list: Activity[],
  day: DraftDay,
  proposal: Proposal,
  resolution: Resolution,
  required: boolean,
) => Activity | undefined;

function findStop(out: Assembled, wish: Wish, ignore: ReadonlySet<string>): Activity | undefined {
  const placeId = wish.resolution.status === 'matched' ? wish.resolution.place.id : undefined;
  const all = out.days.flatMap((d) => d.activities);
  return (
    all.find((a) => placeId !== undefined && a.place?.id === placeId) ??
    all.find((a) => [a.title, a.place?.name].some((n) => n && includesPlaceName(n, wish.name, ignore)))
  );
}

/** The day a missing must-visit fits best: with time to spare, close to what is planned. */
function chooseDay(ctx: AssembleContext, out: Assembled, point: LatLng | undefined): number {
  const { request } = ctx;
  const scores = out.days.map((day, i) => {
    const window = travelDayWindow(request.window, request.input.logistics, {
      isFirst: i === 0,
      isLast: i === out.days.length - 1,
    });
    const middle = centroid(day.activities.flatMap((a) => (a.coordinates ? [a.coordinates] : [])));
    const km = point && middle ? haversineMeters(point, middle) / 1000 : 3;
    const free = window.end - window.start - day.activities.reduce((sum, a) => sum + a.durationMinutes, 0);
    return Math.min(km, 30) + day.activities.length * 2 + (free < 120 ? 50 : 0);
  });
  return scores.indexOf(Math.min(...scores));
}

function addMissingWishes(
  ctx: AssembleContext,
  drafted: DraftDay[],
  out: Assembled,
  wishes: Wish[],
  add: AddStop,
): void {
  const ignore = areaWords(ctx.request);
  const skipped: string[] = [];

  for (const wish of wishes) {
    let stop = findStop(out, wish, ignore);
    if (!wish.required) {
      if (!stop) skipped.push(wish.name);
      continue;
    }
    if (!stop) {
      const { resolution } = wish;
      const place = resolution.status === 'matched' ? resolution.place : undefined;
      const at = chooseDay(ctx, out, place?.location);
      const day = out.days[at] as DayPlan;
      const list = [...day.activities];
      stop = add(
        list,
        drafted[at] as DraftDay,
        {
          name: wish.name,
          query: wish.name,
          type: kindOfPlace(place?.types),
          durationMinutes: 90,
          indoor: true,
          mustBook: false,
          why: 'You asked to see it.',
          description: '',
          tags: [],
          tips: [],
          cost: 0,
          priceNote: '',
        },
        resolution,
        true,
      );
      if (!stop) continue;
      // before the evening, so the repair pass starts from a sensible order
      const evening = day.activities.findIndex(
        (a) => out.slots.get(a.id) === 'dinner' || out.slots.get(a.id) === 'night',
      );
      if (evening >= 0) {
        list.pop();
        list.splice(evening, 0, stop);
      }
      out.days[at] = { ...day, activities: list };
    }
    const id = stop.id;
    out.keep.add(id);
    out.days = out.days.map((d) => ({
      ...d,
      activities: d.activities.map((a) => (a.id === id ? { ...a, isMandatory: true } : a)),
    }));
  }

  if (skipped.length > 0) {
    out.notes.push(`From your imports, not in this plan: ${skipped.slice(0, 8).join(', ')}.`);
  }
}
