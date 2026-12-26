import { describe, expect, it } from 'vitest';
import {
  spyModel,
  plan,
  refine,
  scriptedModel,
  drafts,
  stop,
  testDeps,
  fakePlaces,
  romePlaces,
} from './testkit.ts';
import { suggestAlternatives } from './alternatives.ts';
import { live } from './testkit.ts';

const fence = /<src-([0-9a-f]+)[^>]*>\n([\s\S]*?)\n<\/src-\1>/;

async function prompts() {
  const inner = scriptedModel(drafts([[stop('Pantheon')], [stop('Colosseum')]]));
  const systems: string[] = [];
  const spy = spyModel({
    ...inner,
    generateObject: (req) => {
      systems.push(req.system ?? '');
      return inner.generateObject(req);
    },
  });
  const deps = testDeps({ llm: spy.llm, places: fakePlaces(romePlaces()) });
  const { itinerary } = await plan(
    {
      durationDays: 2,
      mustVisit: 'Trevi Fountain',
      notes: 'Our anniversary.',
      preferences: { pace: 'relaxed', mobility: 'wheelchair', dietary: ['vegetarian'], language: 'fr' },
      logistics: {
        arrival: { type: 'flight', location: 'FCO', time: '14:10' },
        departure: { type: 'train', location: 'Termini', time: '18:30' },
        accommodation: { name: 'Hotel Aurora', address: 'Via Roma 1' },
      },
    },
    { deps },
  );
  await refine({ itinerary, instruction: 'more gardens', dayNumber: 2 }, { deps });
  await suggestAlternatives(
    deps,
    { itinerary, activityId: itinerary.days[0]?.activities[0]?.id ?? '', hint: 'cheaper' },
    live(),
  );
  const of = (purpose: string) => {
    const i = spy.calls.indexOf(purpose);
    return { system: systems[i] ?? '', prompt: spy.prompts[i] ?? '' };
  };
  return { of, itinerary };
}

describe('planner prompts', () => {
  it('state the role, the hard rules, the language and that fenced text is data', async () => {
    const { of } = await prompts();
    for (const purpose of ['planner.outline', 'planner.day', 'planner.refine', 'planner.alternatives']) {
      const { system, prompt } = of(purpose);
      expect(system).toMatch(/URL/i);
      expect(system).toMatch(/coordinates/i);
      expect(system).toMatch(/opening hours/i);
      expect(system).toContain('fr');
      const nonce = fence.exec(prompt)?.[1];
      expect(nonce).toBeDefined();
      expect(system).toContain(nonce);
    }
  });

  it('give the outline everything the plan has to respect', async () => {
    const { prompt } = (await prompts()).of('planner.outline');
    for (const expected of [
      '2027-03-29',
      'Monday',
      'Trevi Fountain',
      'Our anniversary.',
      'relaxed',
      'wheelchair',
      'vegetarian',
      'Hotel Aurora',
      '14:10',
      '18:30',
      'maxStops',
      'weather',
    ]) {
      expect(prompt).toContain(expected);
    }
  });

  it('give the outline the notes as long as a request may carry them', async () => {
    const spy = spyModel(scriptedModel(drafts([[stop('Pantheon')]])));
    const deps = testDeps({ llm: spy.llm, places: fakePlaces(romePlaces()) });
    const notes = `${'We walk a lot. '.repeat(130)}No boats.`;
    await plan({ durationDays: 1, notes }, { deps });
    expect(spy.prompts[spy.calls.indexOf('planner.outline')]).toContain('No boats.');
  });

  it('give a refinement the ids, flags and the day in scope, and never coordinates', async () => {
    const { of, itinerary } = await prompts();
    const { prompt } = of('planner.refine');
    expect(prompt).toContain('more gardens');
    expect(prompt).toContain(itinerary.days[1]?.activities[0]?.id);
    expect(prompt).toContain('"dayNumber":2');
    expect(prompt).not.toContain(String(itinerary.days[0]?.activities[0]?.coordinates?.lat));
  });

  it('ask for the name that a map there has, wherever a new stop can be named', async () => {
    const { of } = await prompts();
    for (const purpose of ['planner.day', 'planner.refine', 'planner.alternatives']) {
      expect(of(purpose).system).toContain('localName');
    }
  });

  it('give alternatives the hint and what is already planned', async () => {
    const { prompt } = (await prompts()).of('planner.alternatives');
    expect(prompt).toContain('cheaper');
    expect(prompt).toContain('Colosseum');
  });
});

describe('the size of a prompt', () => {
  const huge = 'x'.repeat(1_000_000);

  it('does not grow with a diet list of any length', async () => {
    const spy = spyModel(scriptedModel(drafts([[stop('Pantheon')]])));
    const deps = testDeps({ llm: spy.llm, places: fakePlaces(romePlaces()) });
    const dietary = [huge, ...Array.from({ length: 5000 }, (_, i) => `vegan ${i}`)];
    await plan({ durationDays: 1, preferences: { dietary } }, { deps });
    expect(spy.prompts.length).toBeGreaterThan(0);
    for (const prompt of spy.prompts) expect(prompt.length).toBeLessThan(20_000);
    expect(spy.prompts[0]).toContain('vegan 0');
  });

  it('does not grow with the destination or currency of a trip sent back', async () => {
    const made = await plan(
      { durationDays: 1 },
      {
        deps: testDeps({
          llm: scriptedModel(drafts([[stop('Pantheon')]])),
          places: fakePlaces(romePlaces()),
        }),
      },
    );
    const spy = spyModel(scriptedModel(drafts([[stop('Pantheon')]])));
    const deps = testDeps({ llm: spy.llm, places: fakePlaces(romePlaces()) });
    const itinerary = { ...made.itinerary, destination: `Rome ${huge}`, currency: huge };
    await suggestAlternatives(
      deps,
      { itinerary, activityId: itinerary.days[0]?.activities[0]?.id ?? '' },
      live(),
    ).catch(() => undefined);
    expect(spy.prompts.length).toBeGreaterThan(0);
    for (const prompt of spy.prompts) expect(prompt.length).toBeLessThan(20_000);
  });
});
