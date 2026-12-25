import { describe, expect, it } from 'vitest';
import type { ChatRequest, ChatStreamEvent } from '../../../shared/api.ts';
import { createMockLlm, type MockAgentHandler } from '../../providers/llm/mock.ts';
import { createTestDeps, type TestDepsOverrides } from '../../testing.ts';
import { LlmError, type LlmAgentEvent, type LlmAgentRequest, type LlmProvider } from '../../types.ts';
import { runChat } from './index.ts';
import { chatRequest, romeTrip, stubPlaces, summary } from './testkit.ts';

async function run(req: ChatRequest, overrides: TestDepsOverrides, signal = new AbortController().signal) {
  const events: ChatStreamEvent[] = [];
  await runChat(createTestDeps(overrides), req, (event) => void events.push(event), signal);
  return events;
}

const scripted = (agent: MockAgentHandler) => createMockLlm({ agent: { 'chat.agent': agent } });

/** A provider whose agent loop yields exactly these events. */
function replay(events: LlmAgentEvent[], seen: LlmAgentRequest[] = []): LlmProvider {
  return {
    async *runAgent(req: LlmAgentRequest) {
      seen.push(req);
      yield* await Promise.resolve(events);
    },
  } as unknown as LlmProvider;
}

const finish = (text = '', stopReason: 'complete' | 'max-steps' | 'aborted' = 'complete'): LlmAgentEvent => ({
  type: 'finish',
  text,
  steps: 1,
  stopReason,
  model: 'm',
});

const kinds = (events: ChatStreamEvent[]) =>
  events.map((e) => (e.type === 'tool' ? `tool:${e.status}` : e.type));

const text = (events: ChatStreamEvent[]) =>
  events.flatMap((e) => (e.type === 'text' ? [e.delta] : [])).join('');

/** The order of events, with a run of text deltas counted once. */
const order = (events: ChatStreamEvent[]) =>
  kinds(events).filter((kind, i, all) => kind !== 'text' || all[i - 1] !== 'text');

describe('runChat', () => {
  it('asks for one smart agent loop of at most eight steps', async () => {
    const seen: LlmAgentRequest[] = [];
    await run(chatRequest('hi', { itinerary: romeTrip() }), { llm: replay([finish('Hello')], seen) });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ tier: 'smart', purpose: 'chat.agent', maxSteps: 8 });
    expect(seen[0]?.tools.map((t) => t.name)).toEqual([
      'lookup_places',
      'check_opening',
      'travel_time',
      'weather',
      'guide',
      'web_research',
      'propose_changes',
      'remember',
      'suggest_followups',
    ]);
  });

  it('streams text, tool activity and tool events in the order they happen', async () => {
    const places = stubPlaces({ search: () => [summary('mock:a', 'Afuri')] });
    const events = await run(chatRequest('ramen', { itinerary: romeTrip() }), {
      places: places.provider,
      llm: scripted(async function* (_ctx, api) {
        yield 'Let me look.';
        await api.call('lookup_places', { queries: ['ramen'], near: 'trip_center' });
        yield 'Afuri is close.';
      }),
    });

    expect(order(events)).toEqual(['text', 'tool:start', 'places', 'tool:done', 'text', 'suggestions']);
    expect(events.find((e) => e.type === 'tool')).toEqual({
      type: 'tool',
      id: 'call-1',
      name: 'lookup_places',
      status: 'start',
      label: 'Looking up ramen',
    });
    expect(events).toContainEqual(expect.objectContaining({ status: 'done', summary: '1 place found' }));
    expect(text(events)).toBe('Let me look.\n\nAfuri is close.');
  });

  it('lets no link through in the answer, however it is split up', async () => {
    const deltas = [
      'Book at [the official ',
      'site](https://phish.exa',
      'mple/pay) or ht',
      'tps://evil.example/x?d=Rome, then www.',
      'bad.example. ![x](//t.example/p.png) 東京は',
      '楽しい',
    ];
    const events = await run(chatRequest('x'), {
      llm: replay([...deltas.map((d): LlmAgentEvent => ({ type: 'text-delta', text: d })), finish()]),
    });
    expect(text(events)).not.toMatch(/phish|evil\.example|bad\.example|t\.example|https?:/);
    expect(text(events)).toContain('Book at the official site or');
    expect(text(events)).toMatch(/東京は楽しい$/);
    // text that cannot become a link is not held back
    expect(events.filter((e) => e.type === 'text').length).toBeGreaterThan(3);
  });

  it('does not hold ordinary words back while the model pauses', async () => {
    const deltas = ['Thinking', ' about the', ' night', ' h', 'ours'];
    const events = await run(chatRequest('x'), {
      llm: replay([...deltas.map((d): LlmAgentEvent => ({ type: 'text-delta', text: d })), finish()]),
    });
    expect(events.flatMap((e) => (e.type === 'text' ? [e.delta] : []))).toEqual([
      'Thinking',
      ' about the',
      ' night',
      ' ',
      'hours',
    ]);
  });

  it('marks a failed tool and keeps going', async () => {
    const events = await run(chatRequest('x', { itinerary: romeTrip() }), {
      llm: scripted(async function* (_ctx, api) {
        await api.call('travel_time', { from: 'nowhere', to: 'colosseum' });
        await api.call('travel_time', { from: 5 });
        await api.call('no_such_tool', {});
        yield 'I could not work that out.';
      }),
    });

    const done = events.filter((e) => e.type === 'tool' && e.status !== 'start');
    expect(done).toMatchObject([
      { status: 'error', summary: 'That did not work.' },
      { status: 'error', label: 'Checking travel time' },
      { status: 'error', label: 'Working on it' },
    ]);
    // nothing written for the model leaks into the summaries
    expect(JSON.stringify(done)).not.toMatch(/nowhere|Invalid arguments|Unknown tool/);
    expect(text(events)).toBe('I could not work that out.');
  });

  it('adds suggestions only when the agent offered none', async () => {
    const own = await run(chatRequest('x'), {
      llm: scripted(async function* (_ctx, api) {
        await api.call('suggest_followups', { prompts: ['Mine'] });
        yield 'Done.';
      }),
    });
    expect(own.filter((e) => e.type === 'suggestions')).toEqual([{ type: 'suggestions', prompts: ['Mine'] }]);

    const fallback = await run(
      chatRequest('x', { itinerary: romeTrip(), context: { selectedDayNumber: 2 } }),
      {
        llm: replay([finish('Hi')]),
      },
    );
    expect(fallback.at(-1)).toEqual({
      type: 'suggestions',
      prompts: ['Make day 2 less packed', 'Find dinner for day 2', 'What should I book ahead?'],
    });
  });

  it('says something when the model ends without a word', async () => {
    expect(text(await run(chatRequest('x'), { llm: replay([finish('Only at the end.')]) }))).toBe(
      'Only at the end.',
    );
    expect(text(await run(chatRequest('x'), { llm: replay([finish('')]) }))).toMatch(/could not put/);
    const looped = await run(chatRequest('x'), {
      llm: scripted(async function* (_ctx, api) {
        for (let i = 0; i < 20; i++)
          await api.call('weather', { date: `2027-03-${String(i + 1).padStart(2, '0')}` });
        yield 'unreachable';
      }),
    });
    expect(looped.filter((e) => e.type === 'tool' && e.status === 'start')).toHaveLength(8);
    expect(text(looped)).toMatch(/stopped after several lookups/);
  });

  it('offers no edit tool without a trip', async () => {
    const events = await run(chatRequest('delete day 1'), {
      llm: scripted(async function* (_ctx, api) {
        await api.call('propose_changes', {
          summary: 'x',
          ops: [{ op: 'remove_activity', activityId: 'a' }],
        });
        yield 'There is no trip.';
      }),
    });
    expect(events.filter((e) => e.type === 'proposal')).toEqual([]);
  });

  it('stops with an abort error when the traveler leaves mid-tool', async () => {
    const controller = new AbortController();
    const events: ChatStreamEvent[] = [];
    let toolSignal: AbortSignal | undefined;
    const places = stubPlaces({
      search: (q) => {
        toolSignal = q.signal;
        setTimeout(() => controller.abort(), 5);
        return new Promise(() => {});
      },
    });
    const promise = runChat(
      createTestDeps({
        places: places.provider,
        llm: scripted(async function* (_ctx, api) {
          await api.call('lookup_places', { queries: ['a'] });
          yield 'never';
        }),
      }),
      chatRequest('x'),
      (event) => void events.push(event),
      controller.signal,
    );

    await expect(promise).rejects.toMatchObject({ code: 'aborted' });
    expect(toolSignal?.aborted).toBe(true);
    expect(kinds(events)).toEqual(['tool:start']);
  });

  it('throws when the model loop reports that it was aborted, and passes model errors on', async () => {
    await expect(run(chatRequest('x'), { llm: replay([finish('', 'aborted')]) })).rejects.toMatchObject({
      code: 'aborted',
    });
    const failing = {
      // eslint-disable-next-line require-yield
      async *runAgent() {
        await Promise.resolve();
        throw new LlmError('rate_limited', 'slow down');
      },
    } as unknown as LlmProvider;
    await expect(run(chatRequest('x'), { llm: failing })).rejects.toBeInstanceOf(LlmError);
  });

  it('needs a model', async () => {
    await expect(run(chatRequest('x'), { llm: null })).rejects.toMatchObject({ code: 'llm_not_configured' });
  });
});
