import { describe, expect, it, vi } from 'vitest';
import { LearnResponseSchema, type ChatStreamEvent } from '../../shared/api.ts';
import { createApp } from '../app.ts';
import { createTestDeps, postJson, readSSE } from '../testing.ts';
import { LlmError, type LlmAgentRequest, type LlmProvider } from '../types.ts';
import { generated } from './fixtures.ts';

const user = (text: string) => ({ role: 'user', text });

describe('POST /api/chat', () => {
  it('streams a whole turn ending in done, not to be cached', async () => {
    const app = createApp(createTestDeps());
    const itinerary = await generated(app);
    const res = await app.request(
      '/api/chat',
      postJson({ messages: [user('Make day 2 lighter')], itinerary }),
    );

    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const events = await readSSE<ChatStreamEvent>(res);
    expect(events.map((e) => e.type)).toEqual([
      'tool',
      'proposal',
      'tool',
      ...events.filter((e) => e.type === 'text').map(() => 'text'),
      'suggestions',
      'done',
    ]);
  });

  it('ends in an error event without done when the model fails mid-stream', async () => {
    const llm = {
      async *runAgent() {
        yield await Promise.resolve({ type: 'text-delta', text: 'Well' });
        throw new LlmError('rate_limited', 'slow down');
      },
    } as unknown as LlmProvider;
    const res = await createApp(createTestDeps({ llm })).request(
      '/api/chat',
      postJson({ messages: [user('hi')] }),
    );
    const events = await readSSE<ChatStreamEvent>(res);
    expect(events.map((e) => e.type)).toEqual(['text', 'error']);
  });

  it('aborts the running tool when the client disconnects', async () => {
    let toolSignal: AbortSignal | undefined;
    const llm = {
      async *runAgent(req: LlmAgentRequest) {
        const weather = req.tools.find((t) => t.name === 'guide');
        yield { type: 'tool-call', id: '1', name: 'guide', args: { topic: 'food', destination: 'Rome' } };
        await weather?.execute({ topic: 'food', destination: 'Rome' }, { signal: req.signal });
      },
    } as unknown as LlmProvider;
    const travelGuide = vi.fn((_city: string, _language: string, signal?: AbortSignal) => {
      toolSignal = signal;
      return new Promise<null>(() => {});
    });
    const deps = createTestDeps({ llm, knowledge: { travelGuide } as never });

    const res = await createApp(deps).request('/api/chat', postJson({ messages: [user('food?')] }));
    const reader = res.body?.getReader();
    await reader?.read();
    await vi.waitFor(() => expect(toolSignal).toBeDefined());
    await reader?.cancel();
    await vi.waitFor(() => expect(toolSignal?.aborted).toBe(true));
  });

  it('refuses a request that does not end with the traveler, or without a model', async () => {
    const app = createApp(createTestDeps());
    const bad = await app.request('/api/chat', postJson({ messages: [{ role: 'model', text: 'hi' }] }));
    expect(bad.status).toBe(400);
    const none = createApp(createTestDeps({ llm: null }));
    expect((await none.request('/api/chat', postJson({ messages: [user('hi')] }))).status).toBe(503);
  });
});

describe('POST /api/profile/learn', () => {
  it('suggests memories from what the traveler did, in demo mode', async () => {
    const activity = (title: string) => ({ title, type: 'food', tags: ['street_food'] });
    const res = await createApp(createTestDeps()).request(
      '/api/profile/learn',
      postJson({
        profile: {},
        signals: [
          { kind: 'like', activity: activity('Trapizzino'), at: '2026-05-01T10:00:00Z' },
          { kind: 'locked', activity: activity('Market lunch'), at: '2026-05-01T11:00:00Z' },
        ],
      }),
    );
    expect(res.status).toBe(200);
    const body = LearnResponseSchema.parse(await res.json());
    expect(body.suggestions).toEqual([
      expect.objectContaining({ text: 'Enjoys street food stops.', kind: 'like', source: 'feedback' }),
    ]);
  });

  it('rejects an empty or oversized batch', async () => {
    const app = createApp(createTestDeps());
    const many = Array.from({ length: 101 }, () => ({ kind: 'chat', text: 'x', at: 'now' }));
    for (const signals of [[], many]) {
      const res = await app.request('/api/profile/learn', postJson({ profile: {}, signals }));
      expect(res.status).toBe(400);
    }
  });
});
