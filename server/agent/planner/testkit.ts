/** Helpers for the planner tests: scripted models, scripted places and whole runs. */
import {
  GenerateRequestSchema,
  RefineRequestSchema,
  type PlanStreamEvent,
  type RefineRequest,
} from '../../../shared/api.ts';
import type {
  Activity,
  Itinerary,
  LatLng,
  OpeningHours,
  PlaceDetails,
  PlaceProviderId,
} from '../../../shared/schemas.ts';
import { createMockLlm, type MockHandlers, type MockLlmContext } from '../../providers/llm/mock.ts';
import { createTestDeps, type TestDepsOverrides } from '../../testing.ts';
import type { AppDeps, LlmProvider, PlacesProvider } from '../../types.ts';
import { readPayload } from '../payload.ts';
import { generateTrip } from './generate.ts';
import { LIMITS, type Limits } from './limits.ts';
import type { DraftStop } from './llmSchemas.ts';
import { mockHandlers } from './mock.ts';
import { refineTrip } from './refine.ts';
import { fold } from './text.ts';

export const live = () => new AbortController().signal;

/** A Monday, four weeks after the test clock. */
export const MONDAY = '2027-03-29';

/* Models ------------------------------------------------------------------------------------------ */

/** The demo model with some purposes scripted. Answers are still validated against the schema. */
export function scriptedModel(
  object: MockHandlers['object'] = {},
  text: MockHandlers['text'] = {},
): LlmProvider {
  return createMockLlm({
    object: { ...mockHandlers.object, ...object },
    text: { ...mockHandlers.text, ...text },
  });
}

/** Records the context of every structured call. */
export function spyModel(inner: LlmProvider): { llm: LlmProvider; calls: string[]; prompts: string[] } {
  const calls: string[] = [];
  const prompts: string[] = [];
  const llm: LlmProvider = {
    ...inner,
    generateObject: (req) => {
      calls.push(req.purpose ?? '');
      prompts.push(req.prompt ?? '');
      return inner.generateObject(req);
    },
  };
  return { llm, calls, prompts };
}

export const stop = (name: string, extra: Partial<DraftStop> = {}): DraftStop => ({
  name,
  area: null,
  type: 'culture',
  durationMinutes: 90,
  indoor: true,
  mustBook: false,
  why: 'A highlight.',
  estimatedCost: 10,
  placeQuery: null,
  localName: null,
  startTime: null,
  description: '',
  tags: [],
  tips: [],
  priceNote: null,
  ...extra,
});

/** A model that drafts exactly these stops, one list per day. */
export function drafts(days: DraftStop[][]): NonNullable<MockHandlers['object']> {
  return {
    'planner.outline': () => ({
      title: 'A scripted trip',
      summary: 'Scripted.',
      proposedBudget: null,
      days: days.map((stops, i) => ({ dayNumber: i + 1, theme: `Theme ${i + 1}`, city: null, stops })),
    }),
    'planner.day': (ctx: MockLlmContext) => {
      const number = readPayload<{ day: { dayNumber: number } }>(ctx).day?.dayNumber ?? 1;
      return { title: `Theme ${number}`, summary: '', stops: days[number - 1] ?? [] };
    },
    'planner.repair': () => ({ edits: [], summary: '' }),
  };
}

/* Places ------------------------------------------------------------------------------------------ */

export interface FakePlace {
  name: string;
  location: LatLng;
  types?: string[];
  hours?: OpeningHours;
  closedForGood?: boolean;
  wheelchair?: boolean;
  /** Such as `{ servesVeganFood: false }`. */
  attributes?: Record<string, boolean>;
  address?: string;
  website?: string;
}

export const ROME: LatLng = { lat: 41.8986, lng: 12.4768 };
export const near = (dLat: number, dLng = 0): LatLng => ({ lat: ROME.lat + dLat, lng: ROME.lng + dLng });

/** Open these hours every day except `closed` (0 = Sunday). */
export function hours(open: string, close: string, closed: number[] = []): OpeningHours {
  const point = (day: number, time: string) => ({
    day,
    hour: Number(time.slice(0, 2)),
    minute: Number(time.slice(3)),
  });
  return {
    periods: [0, 1, 2, 3, 4, 5, 6]
      .filter((day) => !closed.includes(day))
      .map((day) => ({ open: point(day, open), close: point(day, close) })),
  };
}

export interface FakePlaces extends PlacesProvider {
  /** Every search query and looked-up id, in order. */
  log: string[];
}

export function fakePlaces(
  list: FakePlace[],
  options: { provider?: PlaceProviderId; content?: 'full' | 'reference' } = {},
): FakePlaces {
  const { provider = 'mock', content = 'full' } = options;
  const log: string[] = [];
  const idOf = (p: FakePlace) => `id-${fold(p.name).replace(/\W+/g, '-')}`;

  const details = (p: FakePlace, label: string): PlaceDetails => ({
    provider,
    id: idOf(p),
    // a reference provider only echoes what the caller called the place
    name: content === 'full' ? p.name : label,
    location: p.location,
    ...(content === 'full'
      ? {
          types: p.types ?? [],
          address: p.address,
          websiteUri: p.website,
          openingHours: p.hours,
          businessStatus: p.closedForGood ? 'closed_permanently' : 'operational',
          ...(p.wheelchair === undefined
            ? {}
            : { accessibility: { wheelchairAccessibleEntrance: p.wheelchair } }),
          ...(p.attributes ? { attributes: p.attributes } : {}),
        }
      : {}),
  });

  return {
    id: provider,
    content,
    log,
    searchText: (q) => {
      log.push(q.query);
      const subject = fold(q.query.split(',')[0] ?? '');
      const found = list.filter((p) => fold(p.name).includes(subject) || subject.includes(fold(p.name)));
      return Promise.resolve(found.map((p) => details(p, q.query)));
    },
    getDetails: (id, opts) => {
      log.push(id);
      const found = list.find((p) => idOf(p) === id);
      return Promise.resolve(found ? details(found, opts?.nameHint ?? '') : null);
    },
    autocomplete: () => Promise.resolve([]),
    resolvePhoto: () => Promise.resolve(null),
    attributions: () => [],
  };
}

const placesDown = () => Promise.reject(new Error('places are down'));

export const failingPlaces = (): PlacesProvider => ({
  ...fakePlaces([]),
  searchText: placesDown,
  getDetails: placesDown,
});

/* Runs ------------------------------------------------------------------------------------------- */

export type ResultEvent = Extract<PlanStreamEvent, { type: 'result' }>;

export async function collect(
  run: (emit: (event: PlanStreamEvent) => void) => Promise<void>,
): Promise<PlanStreamEvent[]> {
  const events: PlanStreamEvent[] = [];
  await run((event) => void events.push(event));
  return events;
}

export function resultOf(events: PlanStreamEvent[]): ResultEvent {
  const result = events.find((e): e is ResultEvent => e.type === 'result');
  if (!result) throw new Error('no result event');
  return result;
}

const NO_LOGISTICS = {
  arrival: { type: 'flight', location: '', time: '' },
  departure: { type: 'flight', location: '', time: '' },
  accommodation: { name: '', address: '' },
};

export interface RunOptions {
  deps?: AppDeps;
  profile?: unknown;
  signal?: AbortSignal;
  limits?: Partial<Limits>;
}

export function planRequest(input: Record<string, unknown> = {}, profile?: unknown) {
  return GenerateRequestSchema.parse({
    input: {
      destination: 'Rome',
      startDate: MONDAY,
      durationDays: 1,
      travelers: 2,
      interests: [],
      logistics: NO_LOGISTICS,
      ...input,
    },
    profile,
  });
}

export async function plan(input: Record<string, unknown> = {}, options: RunOptions = {}) {
  const deps = options.deps ?? createTestDeps();
  const events = await collect((emit) =>
    generateTrip(deps, planRequest(input, options.profile), emit, options.signal ?? live(), {
      ...LIMITS,
      ...options.limits,
    }),
  );
  return { ...resultOf(events), events };
}

export async function refine(
  request: Partial<RefineRequest> & { itinerary: Itinerary; instruction: string },
  options: RunOptions = {},
) {
  const deps = options.deps ?? createTestDeps();
  const events = await collect((emit) =>
    refineTrip(deps, RefineRequestSchema.parse(request), emit, options.signal ?? live(), {
      ...LIMITS,
      ...options.limits,
    }),
  );
  return { ...resultOf(events), events };
}

export const testDeps = (overrides: TestDepsOverrides = {}) => createTestDeps(overrides);

export const stopsOf = (itinerary: Itinerary): Activity[] => itinerary.days.flatMap((d) => d.activities);
export const titlesOf = (itinerary: Itinerary): string[][] =>
  itinerary.days.map((d) => d.activities.map((a) => a.title));

export function stopNamed(itinerary: Itinerary, title: string): Activity {
  const found = stopsOf(itinerary).find((a) => a.title === title);
  if (!found) throw new Error(`no stop called ${title}`);
  return found;
}

/** A small real-looking corner of Rome, open every day from nine to nine unless said otherwise. */
export function romePlaces(): FakePlace[] {
  const always = hours('09:00', '21:00');
  return [
    { name: 'Pantheon', location: near(0), types: ['church'], hours: always },
    { name: 'Piazza Navona', location: near(0.001, -0.003), types: ['plaza'], hours: always },
    { name: 'Trevi Fountain', location: near(0.002, 0.007), types: ['tourist_attraction'], hours: always },
    { name: 'Spanish Steps', location: near(0.007, 0.006), types: ['tourist_attraction'], hours: always },
    { name: 'Capitoline Museums', location: near(-0.006, 0.006), types: ['museum'], hours: always },
    { name: 'Roman Forum', location: near(-0.007, 0.009), types: ['historical_landmark'], hours: always },
    { name: 'Colosseum', location: near(-0.008, 0.016), types: ['historical_landmark'], hours: always },
    {
      name: 'Borghese Gallery',
      location: near(0.016, 0.015),
      types: ['art_gallery'],
      hours: hours('09:00', '19:00', [1]),
    },
    {
      name: 'Trattoria Luzzi',
      location: near(-0.009, 0.019),
      types: ['restaurant'],
      hours: hours('12:00', '23:00'),
    },
    {
      name: 'Osteria Corvo',
      location: near(0.001, -0.001),
      types: ['restaurant'],
      hours: hours('12:00', '23:00'),
    },
    { name: 'Bar Notte', location: near(0.002, -0.002), types: ['bar'], hours: hours('18:00', '02:00') },
  ];
}
