/**
 * Behaviour of the foundation chat agent in demo mode. Whoever replaces the agent owns this file;
 * the route contract is covered in `server/routes`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { ChatStreamEventSchema, type ChatRequest, type ChatStreamEvent } from '../../../shared/api.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { createApp } from '../../app.ts';
import { generated } from '../../routes/fixtures.ts';
import { createTestDeps } from '../../testing.ts';
import type { AppDeps, LlmProvider } from '../../types.ts';
import { runChat } from './index.ts';

const deps = createTestDeps();
let itinerary: Itinerary;

beforeAll(async () => {
  itinerary = await generated(createApp(deps));
});

async function chat(text: string, extra: Partial<ChatRequest> = {}, on: AppDeps = deps) {
  const events: ChatStreamEvent[] = [];
  await runChat(
    on,
    { messages: [{ role: 'user', text }], itinerary, ...extra },
    (e) => void events.push(ChatStreamEventSchema.parse(e)),
    new AbortController().signal,
  );
  return events;
}

const of = <T extends ChatStreamEvent['type']>(events: ChatStreamEvent[], type: T) =>
  events.filter((e): e is Extract<ChatStreamEvent, { type: T }> => e.type === type);

describe('runChat', () => {
  it('streams text and suggestions, leaving `done` to the route', async () => {
    const events = await chat('hello');
    expect(of(events, 'text').length).toBeGreaterThan(1);
    expect(events.at(-1)?.type).toBe('suggestions');
    expect(of(events, 'done')).toEqual([]);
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
    expect(of(events, 'text').length).toBeGreaterThan(0);
  });

  it('refuses to change a locked activity', async () => {
    const locked = structuredClone(itinerary);
    const target = locked.days[0]?.activities[0];
    if (target) target.isLocked = true;
    let outcome: unknown;
    const scripted: LlmProvider = {
      ...(deps.llm as LlmProvider),
      async *runAgent(req) {
        const propose = req.tools.find((t) => t.name === 'propose_changes');
        const ops = [{ op: 'remove_activity', activityId: target?.id }];
        outcome = await propose?.execute({ summary: 's', ops }, {}).catch((e: unknown) => e);
        yield { type: 'finish', text: '', steps: 1, stopReason: 'complete', model: 'mock' };
      },
    };
    const events = await chat('x', { itinerary: locked }, createTestDeps({ llm: scripted }));
    expect(String(outcome)).toContain('locked');
    expect(of(events, 'proposal')).toEqual([]);
  });
});
