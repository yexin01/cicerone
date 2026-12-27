import { describe, expect, it, vi } from 'vitest';
import type { ChatRequest, ChatStreamEvent } from '../../../shared/api.ts';
import { createLogger } from '../../lib/logger.ts';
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
    expect(seen[0]).toMatchObject({ tier: 'fast', thinking: 'off', purpose: 'chat.agent', maxSteps: 8 });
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

  it('says so when a look-up took too long, and not that there is none', async () => {
    vi.useFakeTimers();
    try {
      const { provider } = stubPlaces({ search: () => new Promise(() => {}) });
      const pending = run(chatRequest('x', { itinerary: romeTrip() }), {
        places: provider,
        llm: scripted(async function* (_ctx, api) {
          await api.call('lookup_places', { queries: ['a cafe'] });
          yield 'I could not look that up.';
        }),
      });
      await vi.advanceTimersByTimeAsync(60_000);
      const done = (await pending).filter((e) => e.type === 'tool' && e.status !== 'start');
      expect(done).toMatchObject([{ status: 'error', summary: 'Took too long' }]);
    } finally {
      vi.useRealTimers();
    }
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

  it('sets a claim straight that the plan was changed, drafted or not', async () => {
    const itinerary = romeTrip();
    const claim = "Done! I've just added the Colosseum to day 2.";
    const plain = await run(chatRequest('add it', { itinerary }), { llm: replay([finish(claim)]) });
    expect(text(plain)).toBe(
      `${claim}\n\nNothing in your plan has changed with this answer. If you want the change, ask me to draft it for you to review.`,
    );

    const drafted = await run(chatRequest('drop the walk', { itinerary }), {
      llm: scripted(async function* (_ctx, api) {
        await api.call('propose_changes', {
          summary: 'Without the walk',
          ops: [{ op: 'remove_activity', activityId: 'walk' }],
        });
        yield "I've removed the walk.";
      }),
    });
    expect(drafted.some((event) => event.type === 'proposal')).toBe(true);
    expect(text(drafted)).toBe(
      "I've removed the walk.\n\nYour plan has not changed yet: apply the suggested change to make it.",
    );

    const honest = 'I can add it to day 2 if you like. It opens at 09:00.';
    expect(text(await run(chatRequest('x', { itinerary }), { llm: replay([finish(honest)]) }))).toBe(honest);
  });

  it.each([
    ['I moved the walk to the morning.', true],
    ['I just swapped the two stops.', true],
    ['If I moved the walk, lunch would be late.', false],
    ['Shall I move the walk?', false],
  ])('takes "%s" for a claim: %s', async (said, isClaim) => {
    const events = await run(chatRequest('the walk', { itinerary: romeTrip() }), {
      llm: replay([finish(said)]),
    });
    expect(text(events).includes('Nothing in your plan has changed')).toBe(isClaim);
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

  it('stops quietly when the traveler leaves mid-tool', async () => {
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

    await expect(promise).resolves.toBeUndefined();
    expect(toolSignal?.aborted).toBe(true);
    expect(kinds(events)).toEqual(['tool:start']);
  });

  /** A model loop that yields some events and then fails. */
  const failingAfter = (events: LlmAgentEvent[], error: Error) =>
    ({
      async *runAgent() {
        yield* await Promise.resolve(events);
        throw error;
      },
    }) as unknown as LlmProvider;

  it.each([
    ['finishes as aborted', replay([finish('partly', 'aborted')])],
    ['throws an abort error', failingAfter([], new LlmError('aborted', 'cancelled'))],
  ])('treats a loop that %s as a quiet stop', async (_name, llm) => {
    const logger = createLogger({ level: 'silent' });
    const warn = vi.spyOn(logger, 'warn');
    const error = vi.spyOn(logger, 'error');
    await expect(run(chatRequest('x'), { llm, logger })).resolves.toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the mock',
      scripted(async function* () {
        yield await Promise.resolve('never');
      }),
    ],
    ['a provider that throws', failingAfter([], new LlmError('aborted', 'cancelled'))],
  ])('says nothing for a request cancelled before it starts (%s)', async (_name, llm) => {
    await expect(run(chatRequest('x'), { llm }, AbortSignal.abort())).resolves.toEqual([]);
  });

  it('stops quietly when the signal aborts while the mock is answering', async () => {
    const controller = new AbortController();
    const events: ChatStreamEvent[] = [];
    await runChat(
      createTestDeps({
        llm: scripted(async function* () {
          yield 'One ';
          controller.abort();
          yield await Promise.resolve('two');
        }),
      }),
      chatRequest('x'),
      (event) => void events.push(event),
      controller.signal,
    );
    expect(events).toEqual([{ type: 'text', delta: 'One ' }]);
  });

  it('passes a model error on when nothing useful was produced', async () => {
    const llm = failingAfter(
      [{ type: 'text-delta', text: 'Well ' }],
      new LlmError('rate_limited', 'slow down'),
    );
    await expect(run(chatRequest('x'), { llm })).rejects.toBeInstanceOf(LlmError);
  });

  it('gives up after its own time budget, even if the model never returns', async () => {
    const hung = {
      async *runAgent() {
        yield await new Promise<never>(() => {});
      },
    } as unknown as LlmProvider;
    await expect(
      runChat(createTestDeps({ llm: hung }), chatRequest('x'), () => {}, new AbortController().signal, {
        budgetMs: 20,
      }),
    ).rejects.toMatchObject({ code: 'timeout' });
  });

  it('keeps what was found when the time budget runs out', async () => {
    const slow = {
      async *runAgent(req: LlmAgentRequest) {
        const lookup = req.tools.find((t) => t.name === 'lookup_places');
        yield { type: 'tool-call', id: '1', name: 'lookup_places', args: { queries: ['a'] } };
        const result = await lookup?.execute({ queries: ['a'] }, {});
        yield { type: 'tool-result', id: '1', name: 'lookup_places', result, durationMs: 1 };
        await new Promise<never>(() => {});
      },
    } as unknown as LlmProvider;
    const events: ChatStreamEvent[] = [];
    await runChat(
      createTestDeps({ llm: slow, places: stubPlaces({ search: () => [summary('mock:a', 'A')] }).provider }),
      chatRequest('x'),
      (event) => void events.push(event),
      new AbortController().signal,
      { budgetMs: 100 },
    );
    expect(order(events)).toEqual(['tool:start', 'places', 'tool:done', 'text', 'suggestions']);
    expect(text(events)).toMatch(/ran out of time/);
  });

  it('needs a model', async () => {
    await expect(run(chatRequest('x'), { llm: null })).rejects.toMatchObject({ code: 'llm_not_configured' });
  });
});
