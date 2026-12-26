/** Demo mode end to end: the scripted agent against the demo providers and the demo trip. */
import { beforeAll, describe, expect, it } from 'vitest';
import { ChatStreamEventSchema, type ChatRequest, type ChatStreamEvent } from '../../../shared/api.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { createApp } from '../../app.ts';
import { generated } from '../../routes/fixtures.ts';
import { createTestDeps } from '../../testing.ts';
import { runChat } from './index.ts';
import { statedPreference } from './mock.ts';

let itinerary: Itinerary;
beforeAll(async () => {
  const planned = await generated(createApp(createTestDeps()));
  // the cases below ask about a place that is not in the plan, whatever the demo planner picked
  itinerary = {
    ...planned,
    days: planned.days.map((d) => ({
      ...d,
      activities: d.activities.filter((a) => a.title !== 'Colosseum'),
    })),
  };
});

async function ask(text: string, extra: Partial<ChatRequest> = { itinerary }) {
  const events: ChatStreamEvent[] = [];
  await runChat(
    createTestDeps(),
    { messages: [{ role: 'user', text }], ...extra },
    (event) => void events.push(event),
    new AbortController().signal,
  );
  return {
    events,
    said: events.flatMap((e) => (e.type === 'text' ? [e.delta] : [])).join(''),
    tools: events.flatMap((e) => (e.type === 'tool' && e.status === 'start' ? [e.name] : [])),
    types: new Set(events.map((e) => e.type)),
    ops: events.flatMap((e) => (e.type === 'proposal' ? e.change.ops.map((op) => op.op) : [])),
  };
}

describe('the demo agent', () => {
  it.each([
    ['Find ramen near my hotel', ['lookup_places', 'suggest_followups'], 'places'],
    ['Add a ramen dinner to day 2', ['lookup_places', 'propose_changes'], 'proposal'],
    ['Make day 2 lighter', ['propose_changes'], 'proposal'],
    ['Is the Colosseum open on day 1?', ['lookup_places', 'check_opening'], 'places'],
    ['What is the weather like?', ['weather'], 'tool'],
    ['Any strikes or events during my trip?', ['web_research'], 'grounded'],
    ['How do I get around?', ['guide'], 'grounding'],
    ["I'm vegetarian", ['remember'], 'memory'],
  ])('handles "%s"', async (text, tools, type) => {
    const turn = await ask(text);
    expect(turn.tools).toEqual(tools);
    expect(turn.types).toContain(type);
    expect(turn.said).not.toBe('');
    expect(turn.types).toContain('suggestions');
    expect(turn.events.filter((e) => e.type === 'tool' && e.status === 'error')).toEqual([]);
    for (const event of turn.events) expect(ChatStreamEventSchema.safeParse(event).success).toBe(true);
  });

  it('times a journey, looking the hotel up when its position is unknown', async () => {
    const { accommodation } = itinerary.logistics;
    expect(accommodation.coordinates).toBeDefined();
    const located = await ask('How long from my hotel to the Colosseum?');
    expect(located.tools).toEqual(['lookup_places', 'travel_time']);
    expect(located.said).toMatch(/\d+ min on foot/);

    const stay = { name: accommodation.name, address: accommodation.address };
    const logistics = { ...itinerary.logistics, accommodation: stay };
    const turn = await ask('How long from my hotel to the Colosseum?', {
      itinerary: { ...itinerary, logistics },
    });
    expect(turn.tools).toEqual(['lookup_places', 'travel_time', 'lookup_places', 'travel_time']);
    expect(turn.said).toMatch(/\d+ min on foot/);
  });

  it('adds, moves and replaces stops through proposals', async () => {
    const [first] = itinerary.days[0]?.activities ?? [];
    expect((await ask('Add a coffee break to day 1')).ops).toEqual(['add_activity']);
    expect((await ask(`Move ${first?.title} to day 3`)).ops).toEqual(['move_activity']);
    expect((await ask(`Replace ${first?.title} with a museum`)).ops).toEqual(['replace_activity']);
    expect((await ask(`Remove ${first?.title}`)).ops).toEqual(['remove_activity']);
  });

  it('takes an hour for an hour, not for another day', async () => {
    const [first] = itinerary.days[0]?.activities ?? [];
    const opsOf = async (text: string) =>
      (await ask(text)).events.flatMap((e) => (e.type === 'proposal' ? e.change.ops : []));
    const patch = { time: '16:00', timeChosen: true };
    expect(await opsOf(`Move ${first?.title} to 4 pm`)).toEqual([
      { op: 'update_activity', activityId: first?.id, patch },
    ]);
    expect(await opsOf(`Move ${first?.title} to day 2 at 16:00`)).toEqual([
      expect.objectContaining({ op: 'move_activity', activityId: first?.id, toDayNumber: 2 }),
      { op: 'update_activity', activityId: first?.id, patch },
    ]);
    expect(await opsOf('Add a museum at 16:00 to day 2')).toEqual([
      expect.objectContaining({
        op: 'add_activity',
        dayNumber: 2,
        activity: expect.objectContaining(patch) as unknown,
      }),
    ]);
  });

  it('counts to a stop: "the first stop on day 1"', async () => {
    const [first] = itinerary.days[0]?.activities ?? [];
    const turn = await ask('Swap the first stop on day 1 for a good coffee place nearby');
    expect(turn.ops).toEqual(['replace_activity']);
    const op = turn.events.flatMap((e) => (e.type === 'proposal' ? e.change.ops : []))[0];
    expect(op).toMatchObject({ activityId: first?.id });
    // the stop is named after the place found, not after the request
    expect(JSON.stringify(op)).not.toMatch(/good coffee place/i);
  });

  it('answers for the weekday that was asked about', async () => {
    const turn = await ask('Is the Colosseum open on Saturday?');
    expect(turn.said).toContain('on Saturday, March 6');
  });

  it('does not say it checked the web: nothing is looked up in the demo', async () => {
    const turn = await ask('Any strikes or events during my trip?');
    expect(turn.said).toContain('nothing was looked up');
    expect(turn.said).not.toMatch(/checked the live web/);
  });

  it('asks which one rather than inventing a stop from "one of these"', async () => {
    const turn = await ask('Add one of these to day 1');
    expect(turn.tools).toEqual([]);
    expect(turn.said).toContain('Which one');
  });

  it('does not edit another stop when the named one is not in the plan', async () => {
    const turn = await ask('Remove the Eiffel Tower');
    expect(turn.tools).toEqual([]);
    expect(turn.said).toContain('cannot find');
  });

  it('shows why a locked stop cannot be removed', async () => {
    const locked = structuredClone(itinerary);
    const [first] = locked.days[0]?.activities ?? [];
    if (first) first.isLocked = true;
    const turn = await ask(`Remove ${first?.title}`, { itinerary: locked });
    expect(turn.ops).toEqual([]);
    expect(turn.said).toMatch(/locked/);
    expect(turn.events).toContainEqual(expect.objectContaining({ type: 'tool', status: 'error' }));
  });

  it('says when a place is closed at the hour that was asked for', async () => {
    const stop = itinerary.days.flatMap((d) => d.activities).find((a) => a.type === 'culture' && a.place);
    const turn = await ask(`Move ${stop?.title} to 06:30`);
    expect(turn.tools).toEqual(['propose_changes', 'propose_changes']);
    expect(turn.said).toContain(`${stop?.title} is closed then.`);
    expect(turn.ops).toHaveLength(1);
  });

  it('remembers a taste and still answers the request that came with it', async () => {
    const turn = await ask('I love street food, find me some lunch');
    expect(turn.tools).toEqual(['remember', 'lookup_places', 'suggest_followups']);
    expect(turn.events).toContainEqual(expect.objectContaining({ label: 'Looking up lunch' }));
  });

  it('answers a plain question without tools, and asks for a trip before editing', async () => {
    expect((await ask('What is your favourite thing about travel?')).tools).toEqual([]);
    expect((await ask('Add a museum to day 1', {})).said).toContain('Open a trip first');
  });

  it('reads preferences from plain sentences', () => {
    expect(statedPreference('We hate queues.')).toEqual({ text: 'Dislikes queues', kind: 'dislike' });
    expect(statedPreference('Remember that I walk slowly')).toEqual({ text: 'I walk slowly', kind: 'fact' });
    expect(statedPreference('Find lunch')).toBeUndefined();
  });
});
