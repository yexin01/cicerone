/**
 * The chat agent on the real tool loop, with a scripted client in place of the model service. The
 * loop behaves differently from the demo one: how it reports failures, the last step and silence.
 */
import type { Part } from '@google/genai';
import { describe, expect, it } from 'vitest';
import type { ChatStreamEvent } from '../../../shared/api.ts';
import {
  callPart,
  reply,
  script,
  setup,
  textReply,
  type Recorded,
} from '../../providers/llm/__fixtures__/fakeGemini.ts';
import { createTestDeps } from '../../testing.ts';
import { LlmError } from '../../types.ts';
import { runChat } from './index.ts';
import { chatRequest, romeTrip, stubPlaces, summary } from './testkit.ts';

type Handler = Parameters<typeof setup>[0];

async function run(handler: Handler, signal = new AbortController().signal) {
  const fake = setup(handler);
  const events: ChatStreamEvent[] = [];
  const places = stubPlaces({ search: (q) => (q.query === 'nothing' ? [] : [summary('mock:a', 'Afuri')]) });
  const done = runChat(
    createTestDeps({ llm: fake.llm, places: places.provider }),
    chatRequest('change my plan', { itinerary: romeTrip() }),
    (event) => void events.push(event),
    signal,
  );
  return { done, events, requests: fake.requests };
}

const call = (name: string, args: Record<string, unknown>) => reply([callPart(name, args)]);
const propose = (op: Record<string, unknown>) => call('propose_changes', { summary: 'x', ops: [op] });
const remove = (activityId: string) => propose({ op: 'remove_activity', activityId });
const silence = () => reply([] as Part[]);

/** What the model was told the tools returned, in the given request. */
const told = (request: Recorded | undefined) =>
  JSON.stringify(request?.contents.at(-1)?.parts?.map((part) => part.functionResponse?.response));

const text = (events: ChatStreamEvent[]) =>
  events.flatMap((e) => (e.type === 'text' ? [e.delta] : [])).join('');
const types = (events: ChatStreamEvent[]) => new Set(events.map((e) => e.type));

describe('tool failures', () => {
  it.each([
    ['a locked stop', remove('colosseum'), /Colosseum[^}]*locked/],
    ['a must-do stop', remove('borghese'), /must-do/],
    ['an unknown id', remove('act-made-up'), /act-made-up/],
  ])('tell the model why a proposal with %s was refused', async (_name, turn, reason) => {
    const { done, events, requests } = await run(script(turn, textReply('I cannot do that.')));
    await done;
    expect(told(requests[1])).toMatch(reason);
    expect(told(requests[1])).toContain('Nothing was proposed');
    expect(types(events)).not.toContain('proposal');
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool', status: 'error' }));
  });

  it('tell the model what to do about an empty search and unusable arguments', async () => {
    const { done, requests } = await run(
      script(
        call('lookup_places', { queries: ['nothing'] }),
        call('travel_time', { from: 'colosseum' }),
        textReply('Sorry.'),
      ),
    );
    await done;
    expect(told(requests[1])).toContain('Try a more specific name');
    expect(told(requests[2])).toContain('Invalid arguments');
  });
});

describe('the step limit', () => {
  it('is not an error, and proposals made on the way stand', async () => {
    const lookups = Array.from({ length: 6 }, (_, i) => call('weather', { date: `2026-05-0${i + 1}` }));
    const { done, events, requests } = await run(
      script(remove('walk'), ...lookups, textReply('That is as far as I got.')),
    );
    await done;
    expect(requests).toHaveLength(8);
    expect(types(events)).toContain('proposal');
    expect(types(events)).not.toContain('error');
    expect(text(events)).toBe('That is as far as I got.');
    expect(types(events)).toContain('suggestions');
  });

  it('is closed with a fixed line when the last step says nothing', async () => {
    const lookups = Array.from({ length: 6 }, (_, i) => call('weather', { date: `2026-05-0${i + 1}` }));
    const { done, events } = await run(script(remove('walk'), ...lookups, silence(), silence()));
    await done;
    expect(text(events)).toBe('I have drafted a change for you to review.');
  });
});

describe('an empty answer after a tool round', () => {
  it.each([
    [
      'place cards',
      call('lookup_places', { queries: ['ramen'] }),
      'places',
      'The places I found are shown above.',
    ],
    ['a proposal', remove('walk'), 'proposal', 'I have drafted a change for you to review.'],
  ])('ends quietly when %s are already on screen', async (_name, turn, type, line) => {
    const { done, events, requests } = await run(script(turn, silence(), silence()));
    await expect(done).resolves.toBeUndefined();
    // the provider tried the empty turn twice before giving up
    expect(requests).toHaveLength(3);
    expect(types(events)).toContain(type);
    expect(text(events)).toBe(line);
    expect(types(events)).toContain('suggestions');
  });

  it('is not even asked for when the answer came with the follow-ups', async () => {
    const followUps = callPart('suggest_followups', { prompts: ['And day 2?'] });
    const { done, events, requests } = await run(
      script(reply([{ text: 'Day 1 is the busy one.' }, followUps])),
    );
    await expect(done).resolves.toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(text(events)).toBe('Day 1 is the busy one.');
    // the model's own follow-ups, and no second set of default ones
    expect(events.filter((e) => e.type === 'suggestions')).toEqual([
      { type: 'suggestions', prompts: ['And day 2?'] },
    ]);
  });

  it('is no failure when the answer came with something to remember', async () => {
    const remember = callPart('remember', { items: [{ text: 'Eats no meat', kind: 'constraint' }] });
    const turn = reply([{ text: 'Noted, no meat.' }, remember]);
    const { done, events } = await run(script(turn, silence(), silence()));
    await expect(done).resolves.toBeUndefined();
    expect(types(events)).toContain('memory');
    expect(text(events)).toBe('Noted, no meat.');
  });

  it('is still an error when only a preamble was said', async () => {
    const turn = reply([{ text: 'Let me check.' }, callPart('weather', {})]);
    const { done, events } = await run(script(turn, silence(), silence()));
    await expect(done).rejects.toBeInstanceOf(LlmError);
    expect(text(events)).toBe('Let me check.');
  });

  it('is an error when nothing at all was produced', async () => {
    const { done, events } = await run(script(silence(), silence()));
    await expect(done).rejects.toBeInstanceOf(LlmError);
    expect(events).toEqual([]);
  });
});

describe('cancellation', () => {
  it('ends quietly when the loop throws because the request was cancelled', async () => {
    const controller = new AbortController();
    const { done, events } = await run(() => {
      controller.abort();
      return 'hang';
    }, controller.signal);
    await expect(done).resolves.toBeUndefined();
    expect(events).toEqual([]);
  });
});
