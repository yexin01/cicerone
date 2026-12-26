/**
 * Canned planner behaviour for demo mode, driven by the demo gazetteer. It answers like a model,
 * mistakes included: where the trip's weekdays allow, one stop is planned on a day it is closed, so
 * the repair path has something to do.
 */
import { findCityInText } from '../../providers/geocoding/cities.ts';
import type { MockHandlers, MockLlmContext } from '../../providers/llm/mock.ts';
import { DEMO_PLACES, type DemoPlace } from '../../providers/places/gazetteer.ts';
import { weeklyHours } from '../../providers/places/demoHours.ts';
import {
  addDays,
  checkOpen,
  dayOfWeek,
  haversineMeters,
  parseTime,
  formatTime,
} from '../../../shared/engine/index.ts';
import type { LatLng } from '../../../shared/schemas.ts';
import { readPayload } from '../payload.ts';
import type { DraftStop, Edit, Outline, Parsed, StopType } from './llmSchemas.ts';
import type { TripRendering } from './prompts.ts';
import { matchNames } from './text.ts';

/* Places ----------------------------------------------------------------------------------------- */

interface Spot {
  name: string;
  type: StopType;
  kinds: string[];
  location?: LatLng;
  priceLevel: number;
  rating: number;
  blurb: string;
  hours: string;
  closedDays: number[];
}

const SIGHT_PRICES = [0, 8, 16, 28, 45];
const MEAL_PRICES = [10, 15, 28, 55, 90];
const PER_EUR: Record<string, number> = { USD: 1.1, GBP: 0.85, JPY: 160, CHF: 0.95 };

const OUTDOOR = ['park', 'viewpoint', 'plaza', 'neighborhood', 'historical_landmark', 'market'];

function stopType(types: readonly string[]): StopType {
  const first = types[0] ?? '';
  if (first === 'restaurant' || first === 'cafe') return 'food';
  if (['park', 'viewpoint'].includes(first)) return 'nature';
  if (first === 'shopping' || first === 'market') return 'shopping';
  if (first === 'bar') return 'nightlife';
  return 'culture';
}

const fromGazetteer = (p: DemoPlace): Spot => ({
  name: p.name,
  type: stopType(p.types),
  kinds: p.types,
  location: p.location,
  priceLevel: p.priceLevel,
  rating: p.rating,
  blurb: p.blurb,
  hours: p.hours,
  closedDays: p.closedDays,
});

const made = (city: string, suffix: string, type: StopType, kind: string, hours: string): Spot => ({
  name: `${city} ${suffix}`,
  type,
  kinds: [kind],
  priceLevel: 2,
  rating: 4.4,
  blurb: 'A demo suggestion: check the details before you go.',
  hours,
  closedDays: [],
});

/** Destinations outside the gazetteer get generic but valid places. */
function genericSpots(city: string): Spot[] {
  const sight = (suffix: string, type: StopType, kind: string) => made(city, suffix, type, kind, 'always');
  const meal = (suffix: string) => made(city, suffix, 'food', 'restaurant', '09:00-23:00');
  return [
    sight('Old Town Walk', 'culture', 'neighborhood'),
    sight('Art Museum', 'culture', 'art_gallery'),
    sight('Cathedral', 'culture', 'church'),
    sight('Central Market', 'shopping', 'shopping'),
    sight('Riverside Park', 'nature', 'park'),
    sight('History Museum', 'culture', 'museum'),
    sight('Panorama Viewpoint', 'nature', 'viewpoint'),
    sight('Design Quarter', 'shopping', 'shopping'),
    sight('Grand Square', 'culture', 'plaza'),
    sight('Botanical Garden', 'nature', 'park'),
    meal('Corner Trattoria'),
    meal('Harbour Kitchen'),
    meal('Garden Bistro'),
    meal('Lantern Table'),
    meal('Old Mill Tavern'),
    meal('Courtyard Osteria'),
    meal('Station Canteen'),
    made(city, 'Lantern Bar', 'nightlife', 'bar', '18:00-02:00'),
  ];
}

/*
 * Once a city's own places are used up, a long trip moves on to made-up ones. The demo search
 * generates a place for a proper name it does not know, which these words are.
 */
const EXTRA_WORDS = 'Vellano Quillon Brimsel Oriolo Alverne Corvel Mirabek Soltane Pellmar Undine'.split(' ');
/** A second round with other kinds, so that a trip of several weeks does not run out. */
const MORE_WORDS =
  'Ambrel Bassano Cortile Delmara Estrel Fontane Garbelli Iverno Lisandro Montaro Noventa Orsola Piazzetta Quercia Rovello Serrano Tavolo Ulivo Vantella Zerbino'.split(
    ' ',
  );
const EXTRA_KINDS: [suffix: string, type: StopType, kind: string, hours: string][] = [
  ['Gallery', 'culture', 'art_gallery', '09:00-23:00'],
  ['Gardens', 'nature', 'park', 'always'],
  ['Museum', 'culture', 'museum', '09:00-23:00'],
];

function extras(city: string): Spot[] {
  const filler = (name: string, type: StopType, kind: string, hours: string): Spot => ({
    ...made(city, '', type, kind, hours),
    name,
    rating: 1,
  });
  const pair = (word: string, i: number, eatery: string) => {
    const [suffix, type, kind, hours] = EXTRA_KINDS[i % EXTRA_KINDS.length] ?? ['Gallery', 'culture', '', ''];
    return [
      filler(`${eatery} ${word}`, 'food', 'restaurant', '09:00-23:00'),
      filler(`${word} ${suffix}`, type, kind, hours),
    ];
  };
  const words = [...EXTRA_WORDS, ...MORE_WORDS];
  return [
    ...words.flatMap((word, i) => pair(word, i, 'Trattoria')),
    ...words.flatMap((word, i) => [
      ...pair(word, i + 1, 'Osteria'),
      ...pair(word, i + 2, 'Osteria').slice(1),
    ]),
  ];
}

function catalogue(destination: string): { city: string; spots: Spot[] } {
  const known = findCityInText(destination);
  // the demo search reads "garden" as a kind of place, so it cannot find a viewpoint called one
  const findable = (p: DemoPlace) => !/\bgarden\b/i.test(p.name) || p.types.includes('park');
  const gazetteer = known ? DEMO_PLACES.filter((p) => p.city === known.key && findable(p)) : [];
  if (known && gazetteer.length > 0) {
    return { city: known.name, spots: [...gazetteer.map(fromGazetteer), ...extras(known.name)] };
  }
  const city = destination.split(',')[0]?.trim() || 'Demo';
  return { city, spots: genericSpots(city) };
}

const openFor = (spot: Spot, date: string, minutes: number, duration: number) =>
  checkOpen(weeklyHours(spot.hours, spot.closedDays), date, minutes, duration).status === 'open';

const isMeal = (spot: Spot) => spot.type === 'food' && !spot.kinds.includes('cafe');
const isSight = (spot: Spot) => spot.type !== 'food' && spot.type !== 'nightlife';

const INTEREST_KINDS: Record<string, string[]> = {
  'Food & Dining': ['market'],
  'History & Culture': ['historical_landmark', 'museum', 'church', 'temple', 'shrine'],
  'Art & Museums': ['art_gallery', 'museum'],
  'Nature & Outdoors': ['park', 'viewpoint'],
  Shopping: ['shopping', 'market'],
  Relaxation: ['park'],
  Architecture: ['church', 'historical_landmark'],
  'Local Life': ['neighborhood', 'market', 'plaza'],
  'Photo Spots': ['viewpoint', 'plaza'],
};

const interestIn = (spot: Spot, interests: readonly string[]) =>
  interests.find((label) => INTEREST_KINDS[label]?.some((kind) => spot.kinds.includes(kind)));

function toStop(spot: Spot, city: string, money: Money, interests: readonly string[]): DraftStop {
  const prices = isMeal(spot) ? MEAL_PRICES : SIGHT_PRICES;
  const perPerson = prices[spot.priceLevel] ?? 0;
  const interest = interestIn(spot, interests);
  const outdoor = spot.kinds.some((k) => OUTDOOR.includes(k));
  const mustBook = spot.priceLevel >= 2 && spot.kinds.some((k) => ['museum', 'art_gallery'].includes(k));
  return {
    name: spot.name,
    placeQuery: `${spot.name}, ${city}`,
    localName: null,
    area: null,
    type: spot.type,
    startTime: null,
    durationMinutes: spot.type === 'food' ? 75 : spot.type === 'nightlife' ? 90 : 105,
    indoor: !outdoor,
    mustBook,
    why: interest
      ? `Fits your interest in ${interest.toLowerCase()}.`
      : spot.type === 'food'
        ? 'A good table close to the rest of the day.'
        : 'A well-loved part of the city.',
    description: spot.blurb,
    tags: spot.kinds.slice(0, 2),
    tips: mustBook ? ['Reserve a timed entry ahead.'] : outdoor ? ['Wear comfortable shoes.'] : [],
    estimatedCost: Math.round(perPerson * money.travelers * (PER_EUR[money.currency] ?? 1)),
    priceNote: null,
  };
}

interface Money {
  travelers: number;
  currency: string;
}

/* Outline and days ------------------------------------------------------------------------------- */

interface TripFacts extends Money {
  destination: string;
  interests: string[];
  pace: 'relaxed' | 'balanced' | 'packed';
  budgetForWholeTrip: number | null;
  mustVisit: string[];
}

interface MockDay {
  dayNumber: number;
  date: string;
  freeTime: string;
  maxStops: number;
  weather?: string;
}

/** The JSON a prompt fenced as untrusted data. */
function fenced<T>(ctx: MockLlmContext): Partial<T> {
  const match = /<src-([0-9a-f]+)[^>]*>\n([\s\S]*?)\n<\/src-\1>/.exec(ctx.lastUserText);
  try {
    return JSON.parse(match?.[2] ?? '{}') as Partial<T>;
  } catch {
    return {};
  }
}

const SIGHTS_PER_DAY = { relaxed: 2, balanced: 3, packed: 4 };

const freeMinutes = (freeTime: string) => {
  const [from, to] = freeTime.split('-');
  if (!from || !to) return { start: 0, end: 0 };
  const end = parseTime(to);
  return { start: parseTime(from), end: end === 0 ? 24 * 60 : end };
};

const middle = (spots: Spot[]): LatLng | undefined => {
  const points = spots.flatMap((s) => s.location ?? []);
  if (points.length === 0) return undefined;
  return {
    lat: points.reduce((sum, p) => sum + p.lat, 0) / points.length,
    lng: points.reduce((sum, p) => sum + p.lng, 0) / points.length,
  };
};

/** Kilometres, where both ends are known. A made-up place next to real ones counts as far away. */
const distance = (from: LatLng | undefined, spot: Spot) => {
  if (!from) return 0;
  return spot.location ? haversineMeters(from, spot.location) / 1000 : 1000;
};

interface Search {
  spots: Spot[];
  date: string;
  /** Names that are planned already; what is picked is added. */
  used: Set<string>;
}

/** The best sights that are open that day, each close to the ones before it. */
function pickSights({ spots, date, used }: Search, count: number, score: (spot: Spot) => number): Spot[] {
  const picks: Spot[] = [];
  while (picks.length < count) {
    const from = middle(picks);
    const value = (spot: Spot) => score(spot) - 2 * distance(from, spot);
    const next = spots
      .filter((s) => isSight(s) && !used.has(s.name) && openFor(s, date, 11 * 60, 30))
      .sort((a, b) => value(b) - value(a))[0];
    if (!next) break;
    used.add(next.name);
    picks.push(next);
  }
  return picks;
}

/** The sights in order, with lunch and dinner close to them where there is time to eat. */
function withMeals(
  { spots, date, used }: Search,
  picks: Spot[],
  { start, end }: { start: number; end: number },
  morning: number,
): Spot[] {
  const meal = (near: Spot | undefined, at: number) => {
    const found = spots
      .filter((s) => isMeal(s) && !used.has(s.name) && openFor(s, date, at, 75))
      .sort((a, b) => distance(near?.location, a) - distance(near?.location, b) || b.rating - a.rating)[0];
    if (found) used.add(found.name);
    return found;
  };
  const lunch = start <= 13 * 60 && end >= 14 * 60 ? meal(picks[0], LUNCH) : undefined;
  const dinnerAt = Math.max(start, DINNER);
  const dinner = dinnerAt <= 21 * 60 && end >= dinnerAt + 60 ? meal(picks.at(-1), dinnerAt) : undefined;
  return [
    ...picks.slice(0, morning),
    ...(lunch ? [lunch] : []),
    ...picks.slice(morning),
    ...(dinner ? [dinner] : []),
  ];
}

const LUNCH = 12 * 60 + 45;
const DINNER = 19 * 60 + 30;

/** When the stops of a day start, one after the other, with meals and nights out at their times. */
function startTimes(stops: Pick<OutlineStop, 'type' | 'durationMinutes'>[], from: number): string[] {
  let clock = Math.max(from, 9 * 60 + 30);
  let meals = 0;
  return stops.map(({ type, durationMinutes }) => {
    if (type === 'food') {
      clock = Math.max(clock, meals === 0 && from < 15 * 60 ? LUNCH : DINNER);
      meals++;
    }
    if (type === 'nightlife') clock = Math.max(clock, 21 * 60 + 30);
    const startTime = formatTime(clock);
    clock += durationMinutes + 20;
    return startTime;
  });
}

function planDays(ctx: MockLlmContext): Outline {
  const facts = readPayload<TripFacts & { days: MockDay[] }>(ctx);
  const imported = fenced<{ imported: { name: string }[] }>(ctx).imported ?? [];
  const destination = facts.destination ?? 'your destination';
  const { city, spots } = catalogue(destination);
  const money = { travelers: facts.travelers ?? 1, currency: facts.currency ?? 'EUR' };
  const interests = facts.interests ?? [];
  const pace = facts.pace ?? 'balanced';
  const used = new Set<string>();

  const wanted = [...(facts.mustVisit ?? []), ...imported.map((i) => i.name)].flatMap(
    (name) => spots.find((s) => matchNames(name, s.name).score > 0.75) ?? [],
  );
  const score = (spot: Spot) =>
    (wanted.includes(spot) ? 100 : 0) + (interestIn(spot, interests) ? 3 : 0) + spot.rating * 2;
  let plantedClosure = false;

  const days = (facts.days ?? []).map((day) => {
    const { start, end } = freeMinutes(day.freeTime);
    const weekday = dayOfWeek(day.date);
    const room = Math.max(0, end - start);
    // somebody who lands in the evening gets dinner, not sightseeing
    const count = start >= 18 * 60 ? 0 : Math.min(SIGHTS_PER_DAY[pace], Math.floor(room / 150));
    const search = { spots, date: day.date, used };
    const picks = pickSights(search, count, score);
    // the deliberate mistake: one stop on a weekday it does not open
    if (!plantedClosure && picks.length > 1) {
      const shut = spots.find((s) => isSight(s) && !used.has(s.name) && s.closedDays.includes(weekday));
      if (shut) {
        picks[picks.length - 1] = shut;
        used.add(shut.name);
        plantedClosure = true;
      }
    }

    const ordered = withMeals(search, picks, { start, end }, pace === 'packed' ? 2 : 1).slice(
      0,
      day.maxStops,
    );

    return {
      dayNumber: day.dayNumber,
      theme: ordered.length > 0 ? `Around ${picks[0]?.name ?? city}` : 'A day at your own pace',
      city,
      stops: ordered.map((spot) => toStop(spot, city, money, interests)),
    };
  });

  const planned = days.reduce((sum, d) => sum + d.stops.reduce((n, s) => n + s.estimatedCost, 0), 0);
  return {
    title: `${days.length} ${days.length === 1 ? 'day' : 'days'} in ${city}`,
    summary: `A demo plan for ${destination} that mixes well-known sights with good places to eat.`,
    proposedBudget: facts.budgetForWholeTrip ? null : Math.ceil((planned * 1.15) / 50) * 50,
    days,
  };
}

type OutlineStop = {
  name: string;
  type: StopType;
  durationMinutes: number;
  indoor: boolean;
  mustBook: boolean;
  why: string;
  estimatedCost: number;
};

function detailDay(ctx: MockLlmContext) {
  const facts = readPayload<TripFacts & { day: MockDay }>(ctx);
  const outline = fenced<{ outline: { theme: string; city: string; stops: OutlineStop[] } }>(ctx).outline;
  const { city, spots } = catalogue(facts.destination ?? outline?.city ?? '');
  const window = freeMinutes(facts.day?.freeTime ?? '09:00-22:00');
  const times = startTimes(outline?.stops ?? [], window.start);

  const stops = (outline?.stops ?? []).map((stop, i): DraftStop => {
    const spot = spots.find((s) => s.name === stop.name);
    const base = spot
      ? toStop(
          spot,
          city,
          { travelers: facts.travelers ?? 1, currency: facts.currency ?? 'EUR' },
          facts.interests ?? [],
        )
      : undefined;
    return {
      name: stop.name,
      placeQuery: `${stop.name}, ${city}`,
      localName: null,
      area: null,
      type: stop.type,
      startTime: times[i] ?? null,
      durationMinutes: stop.durationMinutes,
      indoor: stop.indoor,
      mustBook: stop.mustBook,
      why: stop.why,
      estimatedCost: stop.estimatedCost,
      description: base?.description ?? '',
      tags: base?.tags ?? [],
      tips: base?.tips ?? [],
      priceNote: null,
    };
  });
  const first = outline?.stops.find((s) => s.type !== 'food')?.name;
  return {
    title: outline?.theme ?? 'A day out',
    summary: first ? `A day built around ${first}.` : 'A quiet day.',
    stops,
  };
}

/* Edits ------------------------------------------------------------------------------------------ */

type Stop = TripRendering['days'][number]['stops'][number];

const NO_EDIT = { dayNumber: null, startTime: null, hourAsked: false, durationMinutes: null, stop: null };

interface Picker {
  trip: TripRendering;
  city: string;
  spots: Spot[];
  taken: Set<string>;
}

function picker(ctx: MockLlmContext): Picker {
  const trip = fenced<{ trip: TripRendering }>(ctx).trip ?? {
    destination: '',
    currency: 'EUR',
    budget: null,
    days: [],
  };
  const { city, spots } = catalogue(trip.destination);
  const taken = new Set(trip.days.flatMap((d) => d.stops.map((s) => s.title)));
  return { trip, city, spots, taken };
}

/** An unused place of a kind that is open in this slot, cheapest first when asked. */
function pickSpot(p: Picker, date: string, time: string, wanted: (s: Spot) => boolean, cheapest = false) {
  const found = p.spots
    .filter((s) => wanted(s) && !p.taken.has(s.name) && openFor(s, date, parseTime(time), 60))
    .sort((a, b) => (cheapest ? a.priceLevel - b.priceLevel : b.rating - a.rating))[0];
  if (found) p.taken.add(found.name);
  return found;
}

const sameKind = (type: string) => (spot: Spot) => (type === 'food' ? isMeal(spot) : isSight(spot));

const asStop = (p: Picker, spot: Spot, why: string): DraftStop => ({
  ...toStop(spot, p.city, { travelers: 2, currency: p.trip.currency }, []),
  why,
});

function repair(ctx: MockLlmContext): { edits: Edit[]; summary: string } {
  const { problems = [] } = readPayload<{
    problems: { activityId: string | null; dayNumber: number | null; kind: string }[];
  }>(ctx);
  const p = picker(ctx);
  const edits: Edit[] = [];
  for (const problem of problems) {
    if (problem.kind === 'empty') {
      const day = p.trip.days.find((d) => d.dayNumber === problem.dayNumber);
      const spot = day && pickSpot(p, day.date, '10:00', isSight);
      if (day && spot) {
        edits.push({
          ...NO_EDIT,
          action: 'add',
          activityId: null,
          dayNumber: day.dayNumber,
          startTime: '10:00',
          stop: asStop(p, spot, 'Something for a free day.'),
        });
      }
    }
    for (const day of p.trip.days) {
      const stop = day.stops.find((s) => s.id === problem.activityId);
      if (!stop) continue;
      const spot = ['closed', 'partial'].includes(problem.kind)
        ? pickSpot(p, day.date, stop.time, sameKind(stop.type))
        : undefined;
      if (spot) {
        edits.push({
          ...NO_EDIT,
          action: 'replace',
          activityId: stop.id,
          stop: asStop(p, spot, 'Open when you would be there.'),
        });
      }
    }
  }
  return { edits, summary: edits.length > 0 ? 'Fixed what was closed or missing.' : 'Nothing to change.' };
}

const FOOD_WORDS = /food|eat|restaurant|dinner|lunch|meal|coffee/i;
const CALMER = /relax|slower|less|fewer|tired/i;

/** A whole day for a date that has nothing on it. */
function fillDay(p: Picker, day: MockDay, calm: boolean): Edit[] {
  const { start, end } = freeMinutes(day.freeTime);
  const search = { spots: p.spots, date: day.date, used: p.taken };
  const room = Math.floor(Math.max(0, end - start) / 150);
  const count = start >= 18 * 60 ? 0 : Math.min(SIGHTS_PER_DAY[calm ? 'relaxed' : 'balanced'], room);
  const picks = pickSights(search, count, (spot) => spot.rating * 2);
  const stops = withMeals(search, picks, { start, end }, 1)
    .slice(0, day.maxStops)
    .map((spot) => asStop(p, spot, 'Something for a free day.'));
  return startTimes(stops, start).map((startTime, i) => ({
    ...NO_EDIT,
    action: 'add',
    activityId: null,
    dayNumber: day.dayNumber,
    startTime,
    stop: stops[i] ?? null,
  }));
}

function refine(ctx: MockLlmContext): { edits: Edit[]; summary: string } {
  const {
    request = '',
    dayNumber,
    emptyDays = [],
  } = readPayload<{ request: string; dayNumber: number | null; emptyDays: MockDay[] }>(ctx);
  const refused = fenced<{ refused: string[] }>(ctx).refused?.join(' ') ?? '';
  const p = picker(ctx);
  const toFill = emptyDays.filter((day) => day.dayNumber === dayNumber || /\b(?:plan|fill)\b/i.test(request));
  if (toFill.length > 0) {
    return {
      edits: toFill.flatMap((day) => fillDay(p, day, CALMER.test(request))),
      summary: 'Planned what was still free.',
    };
  }
  const days = p.trip.days.filter((d) => !dayNumber || d.dayNumber === dayNumber);
  const open = days.flatMap((day) =>
    day.stops.filter((s) => !s.frozen && !refused.includes(s.title)).map((stop) => ({ day, stop })),
  );
  const changeable = open.filter(({ stop }) => !stop.locked && !stop.mustKeep);
  const mentioned = open.find(({ stop }) => request.toLowerCase().includes(stop.title.toLowerCase()));
  const last = (keep: (s: Stop) => boolean) => [...changeable].reverse().find(({ stop }) => keep(stop));

  if (/\b(remove|skip|drop|cancel)\b/i.test(request) && mentioned) {
    return {
      edits: [{ ...NO_EDIT, action: 'remove', activityId: mentioned.stop.id }],
      summary: 'Removed it.',
    };
  }
  if (CALMER.test(request)) {
    const target = last((s) => s.type !== 'food');
    return {
      edits: target ? [{ ...NO_EDIT, action: 'remove', activityId: target.stop.id }] : [],
      summary: 'Made the day lighter.',
    };
  }

  const food = FOOD_WORDS.test(request);
  const cheaper = /cheap|budget|save/i.test(request);
  const target =
    mentioned ??
    (cheaper ? [...changeable].sort((a, b) => b.stop.cost - a.stop.cost)[0] : undefined) ??
    last((s) => (s.type === 'food') === food) ??
    last(() => true);
  if (!target) return { edits: [], summary: 'Nothing on this day can change.' };
  const spot = pickSpot(p, target.day.date, target.stop.time, sameKind(target.stop.type), cheaper);
  if (!spot) return { edits: [], summary: 'No suitable alternative was found.' };
  return {
    edits: [
      {
        ...NO_EDIT,
        action: 'replace',
        activityId: target.stop.id,
        stop: asStop(p, spot, 'You asked for it.'),
      },
    ],
    summary: `Swapped ${target.stop.title} for ${spot.name}.`,
  };
}

function alternatives(ctx: MockLlmContext): { options: DraftStop[] } {
  const {
    destination = '',
    type = 'culture',
    hint,
  } = readPayload<{
    destination: string;
    type: string;
    hint: string | null;
  }>(ctx);
  const { original, alreadyInTrip = [] } = fenced<{
    original: { title: string; time: string; date: string };
    alreadyInTrip: string[];
  }>(ctx);
  const { city, spots } = catalogue(destination);
  const here = spots.find((s) => s.name === original?.title)?.location;
  const options = spots
    .filter(sameKind(type))
    .filter((s) => !alreadyInTrip.includes(s.name))
    .filter((s) => !original || openFor(s, original.date, parseTime(original.time), 60))
    .sort((a, b) => distance(here, a) - distance(here, b) || b.rating - a.rating)
    .slice(0, 6);
  return {
    options: options.map((spot) => ({
      ...toStop(spot, city, { travelers: 2, currency: 'EUR' }, []),
      why: hint ? 'A nearby option that keeps your wish in mind.' : 'A well-liked option close by.',
    })),
  };
}

/* Parsing ---------------------------------------------------------------------------------------- */

const KEYWORDS: [RegExp, string][] = [
  [/food|eat|dining|restaurant/i, 'food'],
  [/\bart\b|museum|galler/i, 'art'],
  [/history|historic|ancient|culture/i, 'history'],
  [/nature|hik|park|outdoor/i, 'nature'],
  [/nightlife|bars?\b|club/i, 'nightlife'],
  [/shop/i, 'shopping'],
  [/coffee|caf/i, 'coffee'],
  [/architect/i, 'architecture'],
  [/music|concert|fado|jazz/i, 'music'],
  [/photo/i, 'photography'],
];

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

type When = Pick<Parsed, 'whenWords' | 'startDate' | 'monthOnly'>;

function whenOf(text: string, today: string): When {
  const day = /\b(?:\d{4}-\d{2}-\d{2}|tomorrow)\b/i.exec(text)?.[0];
  if (day) {
    const startDate = /\d/.test(day) ? day : addDays(today, 1);
    return { whenWords: day, startDate, monthOnly: false };
  }
  // "may" is only a month when it follows a preposition
  const named = new RegExp(`\\b(in|during|next|early|late|mid)\\s+(${MONTHS.join('|')})\\b`, 'i').exec(text);
  if (!named?.[1] || !named[2]) return { whenWords: null, startDate: null, monthOnly: false };
  const month = MONTHS.indexOf(named[2].toLowerCase()) + 1;
  const current = Number(today.slice(5, 7));
  const year = Number(today.slice(0, 4)) + (month < current ? 1 : 0);
  return {
    whenWords: named[0],
    startDate: month === current ? addDays(today, 7) : `${year}-${String(month).padStart(2, '0')}-10`,
    monthOnly: !/early|late|mid/i.test(named[1]),
  };
}

const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const PARTY = ['two', 'three', 'four', 'five', 'six'];

/** "for two", "for 4": a party size that is not followed by a length of stay. */
function partyOf(text: string): number | null {
  const said = /\bfor\s+(\d{1,2}|two|three|four|five|six)\b(?!\s*(?:-|days?|nights?|weeks?))/i.exec(
    text,
  )?.[1];
  if (!said) return null;
  const word = PARTY.indexOf(said.toLowerCase());
  return word >= 0 ? word + 2 : Number(said);
}

/** "5 days", "five nights", "a week", "two weeks", "a weekend". */
function daysOf(text: string): number | null {
  const counted =
    /\b(\d{1,2}|a|one|two|three|four|five|six|seven|eight|nine|ten)[\s-]*(day|night|week)s?\b/i.exec(text);
  if (counted?.[1] && counted[2]) {
    const word = counted[1].toLowerCase();
    const count = word === 'a' ? 1 : NUMBERS.indexOf(word) + 1 || Number(word);
    return counted[2].toLowerCase() === 'week' ? count * 7 : count;
  }
  return /\bweekend\b/i.test(text) ? 3 : null;
}

function parse(ctx: MockLlmContext): Parsed {
  const { today = '2027-03-01' } = readPayload<{ today: string }>(ctx);
  const text = fenced<{ text: string }>(ctx).text ?? '';
  const named = /\b(?:in|to|visit(?:ing)?)\s+(\p{Lu}[\p{L}'-]+(?:\s\p{Lu}[\p{L}'-]+)*)/u.exec(text)?.[1];
  const destination =
    findCityInText(text)?.name ?? (named && !MONTHS.includes(named.toLowerCase()) ? named : null);
  const people = /(?<!\d)(\d{1,3})\s*(?:people|persons|adults|travell?ers|of us)/i.exec(text)?.[1];
  const couple = /partner|wife|husband|couple|girlfriend|boyfriend/i.test(text);
  const solo = /\b(solo|alone|by myself)\b/i.test(text);
  const money = /([€$£])\s?(\d[\d,]*)/.exec(text);
  const symbols: Record<string, string> = { '€': 'EUR', $: 'USD', '£': 'GBP' };

  return {
    destination,
    ...whenOf(text, today),
    endDate: null,
    durationDays: daysOf(text),
    travelers: people ? Number(people) : (partyOf(text) ?? (couple ? 2 : solo ? 1 : null)),
    budgetAmount: money?.[2] ? Number(money[2].replaceAll(',', '')) : null,
    currency: money?.[1] ? (symbols[money[1]] ?? null) : null,
    interests: KEYWORDS.filter(([pattern]) => pattern.test(text)).map(([, id]) => id),
    pace: /relax|slow|easy/i.test(text) ? 'relaxed' : /packed|busy|everything/i.test(text) ? 'packed' : null,
    budgetStyle: /luxur/i.test(text) ? 'luxury' : /cheap|backpack|tight budget/i.test(text) ? 'budget' : null,
    companions: couple ? 'couple' : solo ? 'solo' : /kids|children|family/i.test(text) ? 'family' : null,
    mobility: /wheelchair/i.test(text) ? 'wheelchair' : /stroller|pram/i.test(text) ? 'stroller' : null,
    dietary: ['vegetarian', 'vegan', 'halal', 'kosher'].filter((d) =>
      new RegExp(`\\b${d}\\b`, 'i').test(text),
    ),
    avoid: /crowd/i.test(text) ? ['crowds'] : [],
    mustVisit: [],
    notes: text.slice(0, 2000) || null,
  };
}

export const mockHandlers: MockHandlers = {
  object: {
    'planner.outline': planDays,
    'planner.day': detailDay,
    'planner.repair': repair,
    'planner.refine': refine,
    'planner.alternatives': alternatives,
    'planner.parse': parse,
  },
  text: {
    'planner.research': () => '- Demo mode: no closures or strikes are reported for these dates.',
  },
};
