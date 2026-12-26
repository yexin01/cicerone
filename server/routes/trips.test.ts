/**
 * The five trip endpoints as the client uses them: a plan is made, changed, checked and searched
 * for swaps, all against demo providers.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AlternativesResponseSchema,
  API_PATHS,
  ParseTripResponseSchema,
  PlanStreamEventSchema,
  VerifyResponseSchema,
  type PlanStreamEvent,
} from '../../shared/api.ts';
import { applyOps } from '../../shared/engine/index.ts';
import type { Itinerary } from '../../shared/schemas.ts';
import { createApp } from '../app.ts';
import { createTestDeps, postJson, readSSE } from '../testing.ts';
import { LlmError, type LlmErrorCode, type LlmProvider } from '../types.ts';
import { generated } from './fixtures.ts';

const app = createApp(createTestDeps());
let trip: Itinerary;

beforeAll(async () => {
  trip = await generated(app);
});

const stops = (itinerary: Itinerary) => itinerary.days.flatMap((d) => d.activities);

async function json(path: string, body: unknown, on = app) {
  const res = await on.request(path, postJson(body));
  return { status: res.status, body: await res.json() };
}

async function refined(body: unknown) {
  const res = await app.request(API_PATHS.tripsRefine, postJson(body));
  const events = await readSSE<PlanStreamEvent>(res);
  for (const event of events) expect(PlanStreamEventSchema.safeParse(event).error).toBeUndefined();
  const last = events.at(-1);
  if (last?.type !== 'result') throw new Error(JSON.stringify(last));
  return last;
}

/** A model whose every call fails, or never ends until cancelled. */
function model(generateObject: LlmProvider['generateObject']): LlmProvider {
  return { ...(createTestDeps().llm as LlmProvider), generateObject };
}

describe('generate', () => {
  it('delivers a checked plan', () => {
    expect(trip.days).toHaveLength(3);
    expect(stops(trip).length).toBeGreaterThan(8);
    expect(stops(trip).every((a) => a.verification === 'verified' && a.place && a.coordinates)).toBe(true);
    expect(trip.verifiedAt).toBeDefined();
    expect(trip.generatedBy?.mode).toBe('mock');
  });
});

describe('refine', () => {
  it('changes what was asked and nothing else', async () => {
    const [victim] = trip.days[1]?.activities ?? [];
    const result = await refined({ itinerary: trip, instruction: `Remove ${victim?.title}` });
    expect(stops(result.itinerary).map((a) => a.id)).not.toContain(victim?.id);
    expect(result.itinerary.days[0]).toEqual(trip.days[0]);
    expect(result.changeSummary).toBeTruthy();
  });

  it('validates the request before streaming', async () => {
    expect((await json(API_PATHS.tripsRefine, { itinerary: trip, instruction: '' })).status).toBe(400);
    expect((await json(API_PATHS.tripsRefine, { instruction: 'x' })).status).toBe(400);
  });
});

describe('verify', () => {
  it('checks every stop of a stored trip, with or without a model', async () => {
    for (const on of [app, createApp(createTestDeps({ llm: null }))]) {
      const res = await json(API_PATHS.tripsVerify, { itinerary: trip }, on);
      const { checks, provider } = VerifyResponseSchema.parse(res.body);
      expect(checks.map((c) => c.activityId)).toEqual(stops(trip).map((a) => a.id));
      expect(provider).toBe('mock');
    }
  });
});

describe('alternatives', () => {
  it('answers with swaps that apply to the trip', async () => {
    const [target] = trip.days[0]?.activities ?? [];
    const res = await json(API_PATHS.tripsAlternatives, { itinerary: trip, activityId: target?.id });
    const { alternatives } = AlternativesResponseSchema.parse(res.body);
    expect(alternatives.length).toBeGreaterThan(0);
    for (const { ops } of alternatives) {
      const { itinerary, errors } = applyOps(trip, ops);
      expect(errors).toEqual([]);
      expect(stops(itinerary)).toHaveLength(stops(trip).length);
      expect(stops(itinerary).map((a) => a.title)).not.toContain(target?.title);
    }
  });

  it('answers 404 for a stop that is not in the trip', async () => {
    const res = await json(API_PATHS.tripsAlternatives, { itinerary: trip, activityId: 'nope' });
    expect(res.status).toBe(404);
  });
});

describe('parse', () => {
  it('reads a sentence into the trip form', async () => {
    const res = await json(API_PATHS.tripsParse, { text: 'A week in Kyoto for two in April' });
    const { draft, missing } = ParseTripResponseSchema.parse(res.body);
    expect(draft).toMatchObject({ destination: 'Kyoto', durationDays: 7, travelers: 2 });
    expect(missing).toEqual([]);
  });
});

describe('a model that cannot answer', () => {
  const failing = (code: LlmErrorCode) =>
    createApp(createTestDeps({ llm: model(() => Promise.reject(new LlmError(code, 'no'))) }));

  const cases: [LlmErrorCode, number, string][] = [
    ['rate_limited', 429, 'rate_limited'],
    ['overloaded', 503, 'provider_unavailable'],
    ['not_configured', 503, 'llm_not_configured'],
    ['invalid_output', 502, 'invalid_model_output'],
  ];

  it.each(cases)('%s is answered in words the traveler can act on', async (code, status, apiCode) => {
    const res = await json(API_PATHS.tripsParse, { text: 'Rome' }, failing(code));
    expect(res).toMatchObject({ status, body: { error: { code: apiCode } } });
  });

  it('is cancelled when the client gives up on a JSON request', async () => {
    const state = { started: false, aborted: false };
    const llm = model(
      (req) =>
        new Promise<never>((_resolve, reject) => {
          state.started = true;
          req.signal?.addEventListener('abort', () => {
            state.aborted = true;
            reject(new LlmError('aborted', 'cancelled'));
          });
        }),
    );
    const controller = new AbortController();
    const pending = createApp(createTestDeps({ llm })).request(API_PATHS.tripsParse, {
      ...postJson({ text: 'Rome' }),
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(state.started).toBe(true));
    controller.abort();
    await vi.waitFor(() => expect(state.aborted).toBe(true));
    await Promise.resolve(pending).catch(() => undefined);
  });
});

describe('the price of checking trips', () => {
  // one request, but a place lookup for every stop in it
  it.each([
    ['of whole trips', undefined],
    ['by an id that all of them share', ['same']],
  ])('limits the stops one visitor can have looked up in a minute: %s', async (_name, activityIds) => {
    const deps = createTestDeps({ env: { rateLimitPerMinute: 30 } });
    let lookups = 0;
    const search = deps.places.searchText.bind(deps.places);
    deps.places.searchText = (q) => (lookups++, search(q));
    const limited = createApp(deps);
    const day = trip.days[0]!;
    const crowd = (round: number) => ({
      ...trip,
      days: [
        {
          ...day,
          activities: Array.from({ length: 250 }, (_, i) => ({
            ...day.activities[0]!,
            id: activityIds?.[0] ?? `s${i}`,
            title: `Somewhere ${round} ${i}`,
            place: undefined,
            leg: undefined,
          })),
        },
      ],
    });
    const statuses: number[] = [];
    for (let round = 0; round < 10; round++) {
      const body = { itinerary: crowd(round), activityIds };
      const res = await limited.request(API_PATHS.tripsVerify, postJson(body));
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 3)).toEqual([200, 200, 429]);
    expect(lookups).toBeLessThanOrEqual(600);
  });
});
