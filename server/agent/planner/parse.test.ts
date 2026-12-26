import { describe, expect, it } from 'vitest';
import { ParseTripResponseSchema } from '../../../shared/api.ts';
import { LlmError, type LlmObjectRequest, type LlmProvider } from '../../types.ts';
import { LIMITS } from './limits.ts';
import type { Parsed } from './llmSchemas.ts';
import { parseTripText } from './parse.ts';
import { live, scriptedModel, spyModel, testDeps } from './testkit.ts';

const nothing: Parsed = {
  destination: null,
  whenWords: null,
  startDate: null,
  endDate: null,
  monthOnly: false,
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
      whenWords: 'next Friday',
      startDate: '2027-03-05',
      durationDays: 3,
    });
    expect(result.draft).toEqual({ destination: 'Lisbon', startDate: '2027-03-05', durationDays: 3 });
    expect(result.monthOnly).toBeUndefined();
    expect(result.missing).toEqual(['travelers']);
    expect(result.questions).toEqual(['How many people are traveling?']);
    expect(result.prompt).toContain('"today":"2027-03-01"');
  });

  it('refuses a date the text says nothing about, a past one and a nonsense one', async () => {
    const answer = { destination: 'Lisbon', durationDays: 3, monthOnly: true };
    for (const [text, whenWords, startDate] of [
      ['3 days in Lisbon', null, '2027-03-10'],
      ['3 days in Lisbon', '', '2027-03-10'],
      ['3 days in Lisbon', 'in March', '2027-03-10'],
      ['Lisbon in March', 'in March', '2026-03-10'],
      ['Lisbon in March', 'in March', '2027-02-30'],
      ['Lisbon in March', 'in March', 'soon'],
    ] as const) {
      const result = await parsed(text, { ...answer, whenWords, startDate });
      expect(result.draft.startDate).toBeUndefined();
      expect(result.monthOnly).toBeUndefined();
      expect(result.missing).toContain('startDate');
    }
  });

  it.each([
    ['5 days in Lisbon in May', 'in May', '2027-05-10', true],
    ['5 dagen Lissabon in mei', 'in mei', '2027-05-10', true],
    ['5 dagar i Lissabon i maj', 'i maj', '2027-05-10', true],
    ['5 дней в Лиссабоне в мае', 'в мае', '2027-05-10', true],
    ['5月にリスボンへ5日間', '5月', '2027-05-10', true],
    ['Cinco días en Lisboa este verano', 'este verano', '2027-07-01', true],
    ['5 Tage Lissabon nächste Woche', 'nächste Woche', '2027-03-08', false],
    ['Lisbonne du 3 au 8 mai', 'du 3 au 8 mai', '2027-05-03', false],
    // the model tidies what it copies
    ['Lisbon, May 3-8', 'May 3 – 8', '2027-05-03', false],
  ])('knows a month from a day in any language: %s', async (text, whenWords, startDate, monthOnly) => {
    const result = await parsed(text, { destination: 'Lisbon', whenWords, startDate, monthOnly });
    expect(result.draft.startDate).toBe(startDate);
    expect(result.monthOnly ?? false).toBe(monthOnly);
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

  it.each([
    ['3 days in Rome for 2 people in 2027', 1500, undefined],
    ['3 days at the Grand Canyon from 12 May', 1000, undefined],
    ['Rome, 1.500 euros', 1500, 1500],
    ['Rome, 1,500.00 euros', 1500, 1500],
    ['Rome, 1 500 euros', 1500, 1500],
    ['Rome with $2.5k', 2500, 2500],
    ['Rome, 2 thousand euros', 2000, 2000],
    ['Rome for 2, €900 each', 1800, 1800],
    ['3 days in Rome, 150 a day', 450, 450],
    ['Rome, between 1000 and 1500 euros', 1250, 1250],
    ['3 days in Rome for two thousand euros', 2000, 2000],
  ])('checks the budget against the text: %s', async (text, budgetAmount, expected) => {
    const travelers = text.includes('2') ? 2 : 1;
    const result = await parsed(text, { budgetAmount, travelers, durationDays: 3, currency: 'EUR' });
    expect(result.draft.budgetAmount).toBe(expected);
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
    expect(response.monthOnly).toBe(true);
    expect(response.missing).toEqual([]);
  });

  it.each([
    ['Rome tomorrow for 3 days', '2027-03-02'],
    ['Rome from 2027-04-03', '2027-04-03'],
    ['Rome in late May', '2027-05-10'],
  ])('keeps the day of “%s” in demo mode', async (text, startDate) => {
    const { draft, monthOnly } = await parseTripText(testDeps(), { text, today: '2027-03-01' }, live());
    expect([draft.startDate, monthOnly]).toEqual([startDate, undefined]);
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

  it('tells the model layer how long it waits for the answer', async () => {
    const asked: LlmObjectRequest<unknown>[] = [];
    const inner = scriptedModel({ 'planner.parse': () => nothing });
    const llm: LlmProvider = {
      ...inner,
      generateObject: (req) => {
        asked.push(req);
        return inner.generateObject(req);
      },
    };
    await parseTripText(testDeps({ llm }), { text: 'x' }, live());
    expect(asked[0]?.budgetMs).toBe(LIMITS.parseMs);
  });

  it.each([
    ['could not handle the request', 'The AI service could not handle this request.'],
    ['ran out of room', 'The answer got too long to finish. Try asking for less at once.'],
  ])('says what the model layer says when the model %s', async (_name, message) => {
    const llm = scriptedModel({
      'planner.parse': () => {
        throw new LlmError('upstream', message, { publicMessage: message, retryable: false });
      },
    });
    await expect(parseTripText(testDeps({ llm }), { text: 'x' }, live())).rejects.toMatchObject({
      code: 'upstream',
      publicMessage: message,
    });
  });
});
