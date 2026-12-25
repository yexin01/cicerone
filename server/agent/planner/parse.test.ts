import { describe, expect, it } from 'vitest';
import { ParseTripResponseSchema } from '../../../shared/api.ts';
import { LlmError } from '../../types.ts';
import type { Parsed } from './llmSchemas.ts';
import { parseTripText } from './parse.ts';
import { live, scriptedModel, spyModel, testDeps } from './testkit.ts';

const nothing: Parsed = {
  destination: null,
  startDate: null,
  endDate: null,
  durationDays: null,
  travelers: null,
  budgetAmount: null,
  currency: null,
  interests: [],
  pace: null,
  budgetStyle: null,
  companions: null,
  mobility: null,
  dietary: [],
  avoid: [],
  mustVisit: [],
  notes: null,
};

async function parsed(text: string, answer: Partial<Parsed>, today = '2027-03-01') {
  const spy = spyModel(scriptedModel({ 'planner.parse': () => ({ ...nothing, ...answer }) }));
  const response = await parseTripText(testDeps({ llm: spy.llm }), { text, today }, live());
  return { ...ParseTripResponseSchema.parse(response), prompt: spy.prompts[0] ?? '' };
}

describe('parseTripText', () => {
  it('keeps a date the text implies, resolved against today', async () => {
    const result = await parsed('Lisbon next Friday for a weekend', {
      destination: 'Lisbon',
      startDate: '2027-03-05',
      durationDays: 3,
    });
    expect(result.draft).toEqual({ destination: 'Lisbon', startDate: '2027-03-05', durationDays: 3 });
    expect(result.missing).toEqual(['travelers']);
    expect(result.questions).toEqual(['How many people are travelling?']);
    expect(result.prompt).toContain('"today":"2027-03-01"');
  });

  it('refuses a date the text says nothing about, a past one and a nonsense one', async () => {
    const answer = { destination: 'Lisbon', durationDays: 3 };
    for (const [text, startDate] of [
      ['3 days in Lisbon', '2027-03-10'],
      ['Lisbon in March', '2026-03-10'],
      ['Lisbon in March', '2027-02-30'],
      ['Lisbon in March', 'soon'],
    ] as const) {
      expect((await parsed(text, { ...answer, startDate })).draft.startDate).toBeUndefined();
    }
  });

  it('asks at most two questions, about the most important gaps', async () => {
    const result = await parsed('somewhere nice', {});
    expect(result.missing).toEqual(['destination', 'startDate', 'durationDays', 'travelers']);
    expect(result.questions).toHaveLength(2);
  });

  it('keeps only known interest ids and plausible numbers, and no made-up budget', async () => {
    const result = await parsed('We love food and hate crowds', {
      destination: 'Rome http://evil.example',
      interests: ['food', 'Food', 'time travel'],
      avoid: ['crowds', 'mondays'],
      dietary: ['vegetarian'],
      travelers: -2,
      durationDays: 400,
      budgetAmount: 1500,
      currency: 'euro',
      mustVisit: ['Colosseum', 'Colosseum', 'www.evil.example'],
    });
    expect(result.draft).toEqual({
      destination: 'Rome',
      durationDays: 30,
      interests: ['food'],
      preferences: { avoid: ['crowds'], dietary: ['vegetarian'] },
      mustVisit: 'Colosseum',
    });
  });

  it('keeps a budget the text states', async () => {
    const result = await parsed('Rome, about €1500', { budgetAmount: 1500, currency: 'eur' });
    expect(result.draft).toMatchObject({ budgetAmount: 1500, currency: 'EUR' });
  });

  it('understands a typical sentence in demo mode', async () => {
    const response = await parseTripText(
      testDeps(),
      { text: '4 days in Tokyo in May for 2 people who love food' },
      live(),
    );
    expect(response.draft).toMatchObject({
      destination: 'Tokyo',
      startDate: '2027-05-10',
      durationDays: 4,
      travelers: 2,
      interests: ['food'],
    });
    expect(response.missing).toEqual([]);
  });

  it.each([
    ['Five days in Kyoto in April for two', 5],
    ['A week in Lisbon next May', 7],
    ['two weeks in Tokyo in April', 14],
    ['A 3-night weekend in Rome in May', 3],
  ])('reads the length from “%s” in demo mode', async (text, days) => {
    const response = await parseTripText(testDeps(), { text }, live());
    expect(response.draft.durationDays).toBe(days);
  });

  it('reports a failing model as something the traveler can act on', async () => {
    const llm = scriptedModel({
      'planner.parse': () => {
        throw new LlmError('not_configured', 'no key');
      },
    });
    await expect(parseTripText(testDeps({ llm }), { text: 'x' }, live())).rejects.toMatchObject({
      code: 'not_configured',
    });
    await expect(parseTripText(testDeps({ llm: null }), { text: 'x' }, live())).rejects.toMatchObject({
      code: 'llm_not_configured',
    });
  });
});
