/** Test helpers: a small trip, stub providers, and a way to call one tool as the model would. */
import { act, trip } from '../../../shared/__fixtures__/builders.ts';
import type { ChatRequest, ChatStreamEvent } from '../../../shared/api.ts';
import type { Itinerary, PlaceDetails, PlaceSummary } from '../../../shared/schemas.ts';
import { createMockPlaces } from '../../providers/places/mock.ts';
import { createTestDeps, type TestDepsOverrides } from '../../testing.ts';
import type { AppDeps, PlacesProvider, PlaceTextSearch } from '../../types.ts';
import { createChatTools } from './tools/index.ts';
import { createTurn, toLlmTools, type Turn } from './tools/turn.ts';

const ROME = { lat: 41.9, lng: 12.49 };

/**
 * Two days in Rome from Monday 2026-05-04. Day 1: a locked, verified Colosseum, a lunch and a
 * must-do gallery. Day 2: a walk and a dinner.
 */
export function romeTrip(overrides: Partial<Itinerary> = {}): Itinerary {
  return trip(
    [
      [
        act('colosseum', '09:00', {
          title: 'Colosseum',
          isLocked: true,
          place: { provider: 'mock', id: 'mock:colosseum' },
          coordinates: { lat: 41.8902, lng: 12.4922 },
          verification: 'verified',
        }),
        act('lunch', '12:30', { title: 'Lunch in Monti', type: 'food', estimatedCost: 30 }),
        act('borghese', '15:00', { title: 'Borghese Gallery', isMandatory: true }),
      ],
      [
        act('walk', '10:00', { title: 'Trastevere walk', type: 'leisure' }),
        act('dinner', '19:30', { title: 'Dinner', type: 'food' }),
      ],
    ],
    { destination: 'Rome', title: 'Rome', center: ROME, totalBudget: 1000, travelers: 2, ...overrides },
  );
}

export function chatRequest(text: string, extra: Partial<ChatRequest> = {}): ChatRequest {
  return { messages: [{ role: 'user', text }], ...extra };
}

export function summary(id: string, name: string, extra: Partial<PlaceSummary> = {}): PlaceSummary {
  return { provider: 'mock', id, name, location: ROME, ...extra };
}

/** A places provider that returns what the test says and records what it was asked. */
export function stubPlaces(
  opts: {
    id?: PlacesProvider['id'];
    content?: PlacesProvider['content'];
    search?: (q: PlaceTextSearch) => PlaceSummary[] | Promise<PlaceSummary[]>;
    details?: (id: string) => Partial<PlaceDetails> | null;
  } = {},
) {
  const searches: PlaceTextSearch[] = [];
  const detailCalls: string[] = [];
  const id = opts.id ?? 'mock';
  const provider: PlacesProvider = {
    ...createMockPlaces(),
    id,
    content: opts.content ?? 'full',
    searchText: async (q) => {
      searches.push(q);
      return (await opts.search?.(q)) ?? [];
    },
    getDetails: (placeId) => {
      detailCalls.push(placeId);
      const found = opts.details?.(placeId);
      return Promise.resolve(found ? { provider: id, id: placeId, name: 'Place', ...found } : null);
    },
  };
  return { provider, searches, detailCalls };
}

export interface Harness {
  turn: Turn;
  deps: AppDeps;
  events: ChatStreamEvent[];
  abort: AbortController;
  /** Calls a tool with raw arguments, the way a provider hands on what the model wrote. */
  call: (name: string, args: unknown) => Promise<Record<string, unknown>>;
  /** The events of one type. */
  of: <T extends ChatStreamEvent['type']>(type: T) => Extract<ChatStreamEvent, { type: T }>[];
}

export function harness(req: ChatRequest, overrides: TestDepsOverrides = {}): Harness {
  const deps = createTestDeps(overrides);
  const abort = new AbortController();
  const events: ChatStreamEvent[] = [];
  if (!deps.llm) throw new Error('The test dependencies have no model');
  const turn = createTurn(deps, deps.llm, req, abort.signal);
  const tools = toLlmTools(turn, createChatTools(turn), (event) => {
    events.push(event);
  });
  return {
    turn,
    deps,
    events,
    abort,
    call: async (name, args) => {
      const tool = tools.find((t) => t.name === name);
      if (!tool) throw new Error(`No tool "${name}"`);
      return (await tool.execute(args, { signal: abort.signal })) as Record<string, unknown>;
    },
    of: <T extends ChatStreamEvent['type']>(type: T) =>
      events.filter((e): e is Extract<ChatStreamEvent, { type: T }> => e.type === type),
  };
}
