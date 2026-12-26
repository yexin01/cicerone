/** The two streaming endpoints: planning and chat. */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  API_PATHS,
  ChatStreamEventSchema,
  PlanStreamEventSchema,
  type ChatStreamEvent,
  type PlanStreamEvent,
} from '../../shared/api.ts';
import type { Itinerary } from '../../shared/schemas.ts';
import { createApp } from '../app.ts';
import { createTestDeps, postJson, readSSE } from '../testing.ts';
import { LlmError, type LlmProvider } from '../types.ts';
import { generated, tripInput } from './fixtures.ts';

const app = createApp(createTestDeps());
let itinerary: Itinerary;

beforeAll(async () => {
  itinerary = await generated(app);
});

async function plan(path: string, body: unknown, on = app): Promise<PlanStreamEvent[]> {
  const res = await on.request(path, postJson(body));
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const events = await readSSE<PlanStreamEvent>(res);
  for (const event of events) expect(PlanStreamEventSchema.safeParse(event).error).toBeUndefined();
  return events;
}

async function chat(text: string, on = app): Promise<ChatStreamEvent[]> {
  const res = await on.request(API_PATHS.chat, postJson({ messages: [{ role: 'user', text }], itinerary }));
  expect(res.status).toBe(200);
  const events = await readSSE<ChatStreamEvent>(res);
  for (const event of events) expect(ChatStreamEventSchema.safeParse(event).error).toBeUndefined();
  return events;
}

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
  it('streams valid events that end in one result', async () => {
    const events = await plan(API_PATHS.tripsGenerate, { input: tripInput });
    expect(events.filter((e) => e.type === 'result' || e.type === 'error')).toHaveLength(1);
    expect(events.at(-1)?.type).toBe('result');
    expect(events.some((e) => e.type === 'stage')).toBe(true);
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
  it('streams valid events that end in a result', async () => {
    const events = await plan(API_PATHS.tripsRefine, { itinerary, instruction: 'x', dayNumber: 2 });
    expect(events.at(-1)?.type).toBe('result');
  });

  it('reports a failure in-band', async () => {
    const events = await plan(API_PATHS.tripsRefine, { itinerary, instruction: 'x', dayNumber: 9 });
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'bad_request' });
  });
});

describe('POST /api/chat', () => {
  it('streams valid events that end in done', async () => {
    const events = await chat('hello');
    expect(events.some((e) => e.type === 'text')).toBe(true);
    expect(events.filter((e) => e.type === 'done' || e.type === 'error')).toHaveLength(1);
    expect(events.at(-1)?.type).toBe('done');
  });

  it.each([
    ['nothing from the traveler', { role: 'model', text: 'hi' }],
    ['a message without words', { role: 'user', text: ' \n\t ' }],
  ])('answers %s with a 400 instead of asking the model', async (_case, message) => {
    const res = await app.request(API_PATHS.chat, postJson({ messages: [message] }));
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
    const events = await chat('hi', createApp(createTestDeps({ llm })));
    expect(events.map((e) => e.type)).toEqual(['text', 'error']);
    expect(events[1]).toMatchObject({ code: 'rate_limited', retryable: true });
  });

  it('cancels the agent when the client leaves', async () => {
    await disconnectDuring(API_PATHS.chat, { messages: [{ role: 'user', text: 'hi' }] }, 'Thinking');
  });
});
