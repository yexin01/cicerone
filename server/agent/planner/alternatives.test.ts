import { beforeAll, describe, expect, it } from 'vitest';
import { AlternativesRequestSchema, AlternativesResponseSchema } from '../../../shared/api.ts';
import { applyOps } from '../../../shared/engine/index.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { LlmError } from '../../types.ts';
import { suggestAlternatives } from './alternatives.ts';
import type { DraftStop } from './llmSchemas.ts';
import {
  drafts,
  failingPlaces,
  fakePlaces,
  live,
  near,
  plan,
  romePlaces,
  scriptedModel,
  spyModel,
  stop,
  stopNamed,
  testDeps,
} from './testkit.ts';

let trip: Itinerary;

beforeAll(async () => {
  const llm = scriptedModel(drafts([[stop('Pantheon'), stop('Colosseum')]]));
  trip = (await plan({}, { deps: testDeps({ llm, places: fakePlaces(romePlaces()) }) })).itinerary;
});

async function swaps(
  options: DraftStop[],
  extra: { places?: ReturnType<typeof fakePlaces>; itinerary?: Itinerary } = {},
) {
  const spy = spyModel(scriptedModel({ 'planner.alternatives': () => ({ options }) }));
  const places = extra.places ?? fakePlaces(romePlaces());
  const request = AlternativesRequestSchema.parse({
    itinerary: extra.itinerary ?? trip,
    activityId: stopNamed(trip, 'Pantheon').id,
    hint: 'indoor',
  });
  const response = await suggestAlternatives(testDeps({ llm: spy.llm, places }), request, live());
  return {
    ...AlternativesResponseSchema.parse(response),
    prompt: spy.prompts[0] ?? '',
    activityId: request.activityId,
  };
}

const titles = (result: Awaited<ReturnType<typeof swaps>>) =>
  result.alternatives.map((a) => (a.ops[0]?.op === 'replace_activity' ? a.ops[0].activity.title : ''));

describe('suggestAlternatives', () => {
  it('offers at most three confirmed places, as operations the client can apply', async () => {
    const result = await swaps(
      ['Capitoline Museums', 'Piazza Navona', 'Trevi Fountain', 'Spanish Steps'].map((n) => stop(n)),
    );
    expect(titles(result)).toEqual(['Capitoline Museums', 'Piazza Navona', 'Trevi Fountain']);
    const [first] = result.alternatives;
    expect(first?.summary).toBe('Swap Pantheon for Capitoline Museums');
    const applied = applyOps(trip, first?.ops ?? []);
    const added = stopNamed(applied.itinerary, 'Capitoline Museums');
    expect(added.place?.id).toBe('id-capitoline-museums');
    expect(added.coordinates).toBeDefined();
    expect(added.time).toBe(stopNamed(trip, 'Pantheon').time);
    expect(result.prompt).toContain('indoor');
  });

  it('leaves out what is in the trip, unknown, shut at that time or far away', async () => {
    const places = fakePlaces([
      ...romePlaces(),
      { name: 'Louvre', location: { lat: 48.86, lng: 2.34 }, types: ['museum'] },
    ]);
    // the stop is on a Monday, when the gallery is shut
    const result = await swaps(
      ['Colosseum', 'The Pantheon', 'Borghese Gallery', 'Hall of Wonders', 'Louvre', 'Piazza Navona'].map(
        (n) => stop(n),
      ),
      { places },
    );
    expect(titles(result)).toEqual(['Piazza Navona']);
  });

  it('writes no link, coordinate or price claim of the model into the swap', async () => {
    const result = await swaps([
      stop('Piazza Navona', {
        description: 'Tickets at http://evil.example. Entry is €5.',
        why: 'Lovely.',
        tips: ['See www.evil.example'],
      }),
    ]);
    expect(JSON.stringify(result.alternatives)).not.toMatch(/evil|€5/);
  });

  it('says so when the place may be another one, before and after the swap', async () => {
    const greek = {
      provider: 'osm' as const,
      id: 'greek',
      name: 'Κολοσσαίο',
      location: near(0.002, 0.002),
      types: ['museum'],
    };
    const places = { ...fakePlaces(romePlaces()), searchText: () => Promise.resolve([greek]) };
    const result = await swaps([stop('Hall of Wonders')], { places });
    const applied = applyOps(trip, result.alternatives[0]?.ops ?? []);
    expect(stopNamed(applied.itinerary, 'Hall of Wonders').verification).toBe('ambiguous');
  });

  it('takes over what was meant for the evening, or not', async () => {
    const pantheon = stopNamed(trip, 'Pantheon');
    const tagsAt = async (time: string) => {
      const days = trip.days.map((d) => ({ ...d, activities: [{ ...pantheon, time }] }));
      const options = [stop('Spanish Steps', { indoor: false, startTime: '10:00' })];
      const [first] = (await swaps(options, { itinerary: { ...trip, days } })).alternatives;
      return first?.ops[0]?.op === 'replace_activity' ? first.ops[0].activity.tags : undefined;
    };
    expect(await tagsAt('18:30')).toContain('evening');
    expect(await tagsAt('10:00')).not.toContain('evening');
  });

  it('returns an empty list when nothing holds up', async () => {
    expect((await swaps([stop('Hall of Wonders')])).alternatives).toEqual([]);
    expect((await swaps([])).alternatives).toEqual([]);
  });

  it('fails plainly for an unknown stop, a failing model or a failing places service', async () => {
    const request = { itinerary: trip, activityId: 'nope' };
    await expect(suggestAlternatives(testDeps(), request, live())).rejects.toMatchObject({
      code: 'not_found',
    });

    const known = { itinerary: trip, activityId: stopNamed(trip, 'Pantheon').id };
    const llm = scriptedModel({
      'planner.alternatives': () => {
        throw new LlmError('rate_limited', 'slow down');
      },
    });
    await expect(suggestAlternatives(testDeps({ llm }), known, live())).rejects.toMatchObject({
      code: 'rate_limited',
    });
    await expect(
      suggestAlternatives(testDeps({ places: failingPlaces() }), known, live()),
    ).rejects.toMatchObject({ code: 'provider_unavailable' });
  });
});
