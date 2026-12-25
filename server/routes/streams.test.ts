/** The two streaming endpoints: planning and chat. */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  API_PATHS,
  ChatStreamEventSchema,
  PlanStreamEventSchema,
  type ChatStreamEvent,
  type PlanStreamEvent,
} from '../../shared/api.ts';
import { ItinerarySchema, type Itinerary } from '../../shared/schemas.ts';
import { createApp } from '../app.ts';
import { createTestDeps, postJson, readSSE, TEST_NOW } from '../testing.ts';
import { LlmError, type LlmProvider } from '../types.ts';
import { generated, tripInput } from './fixtures.ts';

const app = createApp(createTestDeps());
let itinerary: Itinerary;

beforeAll(async () => {
  itinerary = await generated(app);
});

const STAGES = ['research', 'candidates', 'draft', 'verify', 'routes', 'schedule', 'finalize'];
const steps = (events: PlanStreamEvent[]) =>
  events.flatMap((e) => (e.type === 'stage' ? [`${e.stage}:${e.status}`] : []));

async function plan(path: string, body: unknown, on = app): Promise<PlanStreamEvent[]> {
  const res = await on.request(path, postJson(body));
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const events = await readSSE<PlanStreamEvent>(res);
  for (const event of events) expect(PlanStreamEventSchema.safeParse(event).error).toBeUndefined();
  return events;
}

async function chat(text: string, body: object = {}, on = app): Promise<ChatStreamEvent[]> {
  const res = await on.request(
    API_PATHS.chat,
    postJson({ messages: [{ role: 'user', text }], itinerary, ...body }),
  );
  expect(res.status).toBe(200);
  const events = await readSSE<ChatStreamEvent>(res);
  for (const event of events) expect(ChatStreamEventSchema.safeParse(event).error).toBeUndefined();
  return events;
}

const of = <T extends ChatStreamEvent['type']>(events: ChatStreamEvent[], type: T) =>
  events.filter((e): e is Extract<ChatStreamEvent, { type: T }> => e.type === type);

/** A model whose work never ends unless it is cancelled. */
function stuckLlm(state: { started: boolean; aborted: boolean }): LlmProvider {
  const wait = (signal: AbortSignal | undefined) =>
    new Promise<never>((_resolve, reject) => {
      state.started = true;
      signal?.addEventListener('abort', () => {
        state.aborted = true;
        reject(new LlmError('aborted', 'cancelled'));
      });
    });
  const base = createTestDeps().llm as LlmProvider;
  return {
    ...base,
    generateObject: (req) => wait(req.signal),
    async *runAgent(req) {
      yield { type: 'text-delta', text: 'Thinking' };
      await wait(req.signal);
    },
  };
}

async function disconnectDuring(path: string, body: unknown, until: string) {
  const state = { started: false, aborted: false };
  const stuck = createApp(createTestDeps({ llm: stuckLlm(state) }));
  const res = await stuck.request(path, postJson(body));
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let seen = '';
  while (!seen.includes(until)) seen += decoder.decode((await reader.read()).value);
  await vi.waitFor(() => expect(state.started).toBe(true));
  await reader.cancel();
  await vi.waitFor(() => expect(state.aborted).toBe(true));
}

describe('POST /api/trips/generate', () => {
  it('reports every stage, an outline and then the result', async () => {
    const events = await plan(API_PATHS.tripsGenerate, { input: tripInput });
    expect(steps(events)).toEqual(STAGES.flatMap((s) => [`${s}:start`, `${s}:done`]));
    const types = events.map((e) => e.type);
    expect(types.indexOf('outline')).toBeGreaterThan(0);
    expect(types.indexOf('outline')).toBeLessThan(types.indexOf('result'));
    expect(types.at(-1)).toBe('result');
  });

  it('plans a complete, consistent itinerary', () => {
    ItinerarySchema.parse(itinerary);
    expect(itinerary.days.map((d) => d.date)).toEqual(['2027-04-05', '2027-04-06', '2027-04-07']);
    expect(itinerary).toMatchObject({
      destination: 'Rome',
      countryCode: 'IT',
      timeZone: 'Europe/Rome',
      createdAt: new Date(TEST_NOW).toISOString(),
      generatedBy: { mode: 'mock', model: 'mock-smart' },
    });
    for (const day of itinerary.days) {
      expect(day.activities.length).toBeGreaterThan(2);
      const times = day.activities.map((a) => a.time);
      expect(times).toEqual([...times].sort());
      day.activities.forEach((activity, i) => {
        expect(activity.coordinates).toBeDefined();
        expect(activity.place?.provider).toBe('mock');
        const last = i === day.activities.length - 1;
        expect(activity.leg === undefined).toBe(last);
        if (activity.leg) {
          expect(activity.leg.options.map((o) => o.id)).toContain(activity.leg.selectedOptionId);
        }
      });
    }
    const titles = itinerary.days.flatMap((d) => d.activities.map((a) => a.title));
    expect(new Set(titles).size).toBe(titles.length);
    const ids = itinerary.days.flatMap((d) => d.activities.map((a) => a.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives the same plan for the same request', async () => {
    await expect(generated(createApp(createTestDeps()))).resolves.toEqual(itinerary);
  });

  it('includes must-visit places', async () => {
    const events = await plan(API_PATHS.tripsGenerate, {
      input: { ...tripInput, destination: 'Lisbon', mustVisit: 'LX Factory' },
    });
    const last = events.at(-1);
    const titles =
      last?.type === 'result' ? last.itinerary.days.flatMap((d) => d.activities.map((a) => a.title)) : [];
    expect(titles).toContain('LX Factory');
  });

  it('plans for a city outside the gazetteer', async () => {
    const events = await plan(API_PATHS.tripsGenerate, { input: { ...tripInput, destination: 'Ljubljana' } });
    const last = events.at(-1);
    expect(last?.type).toBe('result');
    if (last?.type !== 'result') return;
    expect(last.itinerary.days[0]?.activities[0]?.title).toContain('Ljubljana');
  });

  it('validates before streaming', async () => {
    const res = await app.request(API_PATHS.tripsGenerate, postJson({ input: { destination: 'Rome' } }));
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toContain('application/json');
  });

  it('answers 503 as JSON without a model', async () => {
    const res = await createApp(createTestDeps({ llm: null })).request(
      API_PATHS.tripsGenerate,
      postJson({ input: tripInput }),
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: { code: 'llm_not_configured' } });
  });

  it('reports a failing model in-band', async () => {
    const llm: LlmProvider = {
      ...(createTestDeps().llm as LlmProvider),
      generateObject: () => Promise.reject(new LlmError('overloaded', 'busy')),
    };
    const events = await plan(
      API_PATHS.tripsGenerate,
      { input: tripInput },
      createApp(createTestDeps({ llm })),
    );
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'provider_unavailable', retryable: true });
    expect(events.filter((e) => e.type === 'result' || e.type === 'error')).toHaveLength(1);
  });

  it('cancels the work when the client leaves', async () => {
    await disconnectDuring(API_PATHS.tripsGenerate, { input: tripInput }, '"stage":"draft"');
  });
});

describe('POST /api/trips/refine', () => {
  it('returns a visibly changed itinerary with a summary, the same way every time', async () => {
    const body = { itinerary, instruction: 'something else for dinner', dayNumber: 2 };
    const events = await plan(API_PATHS.tripsRefine, body);
    expect(steps(events)).toEqual(STAGES.flatMap((s) => [`${s}:start`, `${s}:done`]));
    const last = events.at(-1);
    expect(last?.type).toBe('result');
    if (last?.type !== 'result') return;
    const titles = (it: Itinerary) => it.days.map((d) => d.activities.map((a) => a.title));
    expect(titles(last.itinerary)[1]).not.toEqual(titles(itinerary)[1]);
    expect(titles(last.itinerary)[0]).toEqual(titles(itinerary)[0]);
    expect(last.changeSummary).toMatch(/^Swapped .+ for .+\.$/);
    expect(await plan(API_PATHS.tripsRefine, body)).toEqual(events);
  });

  it('leaves locked stops alone', async () => {
    const locked = structuredClone(itinerary);
    for (const activity of locked.days[0]?.activities ?? []) activity.isLocked = true;
    const events = await plan(API_PATHS.tripsRefine, {
      itinerary: locked,
      instruction: 'change everything',
      dayNumber: 1,
    });
    const last = events.at(-1);
    if (last?.type !== 'result') throw new Error('no result');
    expect(last.itinerary.days[0]?.activities.map((a) => a.title)).toEqual(
      locked.days[0]?.activities.map((a) => a.title),
    );
    expect(last.itinerary.days[0]?.summary).toContain('change everything');
  });

  it('reports an unknown day in-band', async () => {
    const events = await plan(API_PATHS.tripsRefine, { itinerary, instruction: 'x', dayNumber: 9 });
    expect(events).toEqual([expect.objectContaining({ type: 'error', code: 'bad_request' })]);
  });
});

describe('POST /api/chat', () => {
  it('streams text, suggestions and done', async () => {
    const events = await chat('hello');
    expect(of(events, 'text').length).toBeGreaterThan(1);
    expect(events.map((e) => e.type).slice(-2)).toEqual(['suggestions', 'done']);
  });

  it('shows places around a tool start and done pair', async () => {
    const events = await chat('Find a museum');
    const tools = of(events, 'tool');
    expect(tools.map((t) => [t.name, t.status])).toEqual([
      ['search_places', 'start'],
      ['search_places', 'done'],
    ]);
    expect(tools[0]?.label).toBe('Searching places for "Find a museum"');
    expect(of(events, 'places')[0]?.places.length).toBeGreaterThan(0);
  });

  it.each([
    ['Add a coffee break on day 2', 'add_activity'],
    ['Remove the last stop on day 1', 'remove_activity'],
    ['Move dinner from day 1', 'move_activity'],
  ])('proposes valid operations for "%s"', async (text, op) => {
    const [proposal] = of(await chat(text), 'proposal');
    expect(proposal?.change.ops[0]?.op).toBe(op);
    const ids = itinerary.days.flatMap((d) => d.activities.map((a) => a.id));
    for (const change of proposal?.change.ops ?? []) {
      if ('activityId' in change && change.activityId) expect(ids).toContain(change.activityId);
    }
  });

  it('notes preferences, checks the web and cites sources', async () => {
    const [memory] = of(await chat('Remember that I am vegetarian'), 'memory');
    expect(memory?.items[0]).toMatchObject({ kind: 'constraint', source: 'chat' });
    const [grounded] = of(await chat('Any strikes today?'), 'grounded');
    expect(grounded?.answer.grounding.sources.length).toBeGreaterThan(0);
    expect(grounded?.answer.grounding.searchEntryPointHtml).toBeTruthy();
    const [grounding] = of(await chat('Tell me the history of the Pantheon'), 'grounding');
    expect(grounding?.grounding.sources[0]?.url).toContain('wikipedia.org');
  });

  it('works without an open trip', async () => {
    const events = await chat('Add a coffee break', { itinerary: undefined });
    expect(of(events, 'proposal')).toEqual([]);
    expect(events.at(-1)?.type).toBe('done');
  });

  it('refuses to change a locked activity', async () => {
    const llm = createTestDeps().llm as LlmProvider;
    const locked = structuredClone(itinerary);
    const target = locked.days[0]?.activities[0];
    if (target) target.isLocked = true;
    let outcome: unknown;
    const scripted: LlmProvider = {
      ...llm,
      async *runAgent(req) {
        const propose = req.tools.find((t) => t.name === 'propose_changes');
        const ops = [{ op: 'remove_activity', activityId: target?.id }];
        outcome = await propose?.execute({ summary: 's', ops }, {}).catch((e: unknown) => e);
        yield { type: 'finish', text: '', steps: 1, stopReason: 'complete', model: 'mock' };
      },
    };
    const events = await chat('x', { itinerary: locked }, createApp(createTestDeps({ llm: scripted })));
    expect(String(outcome)).toContain('locked');
    expect(of(events, 'proposal')).toEqual([]);
  });

  it('wants the last message to come from the user', async () => {
    const res = await app.request(API_PATHS.chat, postJson({ messages: [{ role: 'model', text: 'hi' }] }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'bad_request' } });
  });

  it('answers 503 as JSON without a model', async () => {
    const res = await createApp(createTestDeps({ llm: null })).request(
      API_PATHS.chat,
      postJson({ messages: [{ role: 'user', text: 'hi' }] }),
    );
    expect(res.status).toBe(503);
  });

  it('ends with an error event, and no done, when the agent fails', async () => {
    const llm: LlmProvider = {
      ...(createTestDeps().llm as LlmProvider),
      async *runAgent() {
        yield { type: 'text-delta', text: 'So' };
        await Promise.reject(new LlmError('rate_limited', 'slow down', { retryable: true }));
      },
    };
    const events = await chat('hi', {}, createApp(createTestDeps({ llm })));
    expect(events.map((e) => e.type)).toEqual(['text', 'error']);
    expect(events[1]).toMatchObject({ code: 'rate_limited', retryable: true });
  });

  it('cancels the agent when the client leaves', async () => {
    await disconnectDuring(API_PATHS.chat, { messages: [{ role: 'user', text: 'hi' }] }, 'Thinking');
  });
});
