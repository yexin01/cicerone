import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  BriefResponseSchema,
  ImportBookingResponseSchema,
  ImportResponseSchema,
  InspireResponseSchema,
  LearnResponseSchema,
  VerifyResponseSchema,
} from '../../../shared/api.ts';
import { ItinerarySchema } from '../../../shared/schemas.ts';
import { allMockHandlers } from '../../agent/mockRegistry.ts';
import type { LlmAgentEvent, LlmAgentRequest, LlmToolDef } from '../../types.ts';
import { createMockLlm, mergeMockHandlers, type MockHandlers } from './mock.ts';

const base = { tier: 'fast' as const, prompt: 'hi' };

async function collect<T>(events: AsyncIterable<T>): Promise<T[]> {
  const all: T[] = [];
  for await (const event of events) all.push(event);
  return all;
}

describe('mock LLM objects and text', () => {
  const llm = createMockLlm({
    object: { 'a.one': (ctx) => ({ echo: ctx.lastUserText, schema: ctx.schemaName }), 'a.bad': () => ({}) },
    text: { 'a.text': () => 'three short words' },
  });
  const schema = z.object({ echo: z.string(), schema: z.string().optional() });

  it('routes on the purpose and validates the result', async () => {
    const result = await llm.generateObject({ ...base, purpose: 'a.one', schema, schemaName: 'Echo' });
    expect(result.object).toEqual({ echo: 'hi', schema: 'Echo' });
    expect(result.model).toBe('mock-fast');
    expect(await llm.describe()).toEqual({ smart: 'mock-smart', fast: 'mock-fast' });
  });

  it('rejects invalid handler output, naming the purpose', async () => {
    await expect(llm.generateObject({ ...base, purpose: 'a.bad', schema })).rejects.toMatchObject({
      code: 'invalid_output',
      message: expect.stringContaining('a.bad') as string,
    });
  });

  it.each<[string, z.ZodType]>([
    ['verify response', VerifyResponseSchema],
    ['import response', ImportResponseSchema],
    ['booking response', ImportBookingResponseSchema],
    ['brief response', BriefResponseSchema],
    ['inspire response', InspireResponseSchema],
    ['learn response', LearnResponseSchema],
    ['itinerary', ItinerarySchema],
  ])('builds a minimal valid %s without a handler', async (_name, contract) => {
    const result = await llm.generateObject({ ...base, purpose: 'x.unknown', schema: contract });
    expect(contract.safeParse(result.object).success).toBe(true);
  });

  it('says so when no default can satisfy a schema', async () => {
    const impossible = z.object({ code: z.string().regex(/^never-\d{9}$/) });
    await expect(llm.generateObject({ ...base, purpose: 'x.hard', schema: impossible })).rejects.toThrow(
      /x\.hard/,
    );
  });

  it('answers text, streams it word by word and fakes search grounding', async () => {
    await expect(llm.generateText({ ...base, purpose: 'a.text' })).resolves.toMatchObject({
      text: 'three short words',
      sources: [],
    });
    const events = await collect(llm.streamText({ ...base, purpose: 'a.text' }));
    expect(events.map((e) => (e.type === 'text-delta' ? e.text : e.type))).toEqual([
      'three ',
      'short ',
      'words',
      'finish',
    ]);
    const grounded = await llm.generateText({ ...base, grounding: { googleSearch: true } });
    expect(grounded.sources).toHaveLength(2);
    expect(grounded.searchEntryPointHtml).toContain('<div');
    expect(grounded.text).not.toBe('');
  });

  it('honours an aborted signal in every method', async () => {
    const signal = AbortSignal.abort();
    const aborted = { code: 'aborted' };
    await expect(llm.generateText({ ...base, signal })).rejects.toMatchObject(aborted);
    await expect(llm.generateObject({ ...base, schema, signal })).rejects.toMatchObject(aborted);
    await expect(collect(llm.streamText({ ...base, signal }))).rejects.toMatchObject(aborted);
    await expect(
      collect(llm.runAgent({ tier: 'fast', messages: [], tools: [], signal })),
    ).rejects.toMatchObject(aborted);
  });
});

describe('mock LLM agent loop', () => {
  const execute = vi.fn((args: { n: number }) => Promise.resolve({ doubled: args.n * 2 }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tools: LlmToolDef<any>[] = [
    { name: 'double', description: '', parameters: z.object({ n: z.number() }), execute },
    {
      name: 'broken',
      description: '',
      parameters: z.object({}),
      execute: () => Promise.reject(new Error('it broke')),
    },
  ];
  const seen: unknown[] = [];
  const handlers: MockHandlers = {
    agent: {
      'a.loop': async function* (_ctx, api) {
        yield 'Start. ';
        seen.push(await api.call('double', { n: 2 }));
        seen.push(await api.call('broken', {}));
        seen.push(await api.call('double', { n: 'two' }));
        seen.push(await api.call('missing', {}));
        yield 'End.';
      },
    },
  };
  const run = (extra: Partial<LlmAgentRequest> = {}) =>
    collect<LlmAgentEvent>(
      createMockLlm(handlers).runAgent({
        tier: 'smart',
        purpose: 'a.loop',
        messages: [{ role: 'user', text: 'go' }],
        tools,
        ...extra,
      }),
    );

  it('runs tools, reports failures to the handler and finishes', async () => {
    seen.length = 0;
    const events = await run();
    expect(events.map((e) => e.type)).toEqual([
      'text-delta',
      'tool-call',
      'tool-result',
      'tool-call',
      'tool-result',
      'tool-call',
      'tool-result',
      'tool-call',
      'tool-result',
      'text-delta',
      'finish',
    ]);
    expect(events[2]).toMatchObject({ name: 'double', result: { doubled: 4 } });
    expect(events[4]).toMatchObject({ name: 'broken', error: 'it broke' });
    expect(seen[1]).toEqual({ error: 'it broke' });
    expect(seen[2]).toMatchObject({ error: expect.stringContaining('number') as string });
    expect(seen[3]).toMatchObject({ error: 'Unknown tool "missing"' });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(events.at(-1)).toMatchObject({ stopReason: 'complete', steps: 5, text: 'End.' });
  });

  it('stops at maxSteps', async () => {
    const events = await run({ maxSteps: 2 });
    expect(events.filter((e) => e.type === 'tool-call')).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ type: 'finish', stopReason: 'max-steps', steps: 2 });
  });

  it('stops when aborted midway', async () => {
    const controller = new AbortController();
    const events: LlmAgentEvent[] = [];
    for await (const event of createMockLlm(handlers).runAgent({
      tier: 'fast',
      purpose: 'a.loop',
      messages: [],
      tools,
      signal: controller.signal,
    })) {
      events.push(event);
      controller.abort();
    }
    expect(events.at(-1)).toMatchObject({ type: 'finish', stopReason: 'aborted' });
    expect(events.filter((e) => e.type === 'tool-call')).toHaveLength(0);
  });
});

describe('mergeMockHandlers', () => {
  it('combines modules and refuses a purpose claimed twice', () => {
    const one = { object: { 'a.x': () => 1 } };
    const two = { text: { 'b.y': () => 'y' } };
    expect(Object.keys(mergeMockHandlers(one, two).text ?? {})).toEqual(['b.y']);
    expect(() => mergeMockHandlers(one, { text: { 'a.x': () => '' } })).toThrow(/a\.x/);
  });

  it('has a handler for every purpose the agents use', () => {
    const purposes = [allMockHandlers.object, allMockHandlers.text, allMockHandlers.agent].flatMap((group) =>
      Object.keys(group ?? {}),
    );
    expect(purposes.sort()).toEqual([
      'brief.compose',
      'brief.inspire',
      'brief.live',
      'chat.agent',
      'chat.grounded',
      'import.booking',
      'import.extract',
      'planner.alternatives',
      'planner.draft',
      'planner.parse',
      'planner.refine',
      'profile.learn',
    ]);
  });
});
