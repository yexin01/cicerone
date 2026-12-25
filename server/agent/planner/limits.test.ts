/** Requests that cannot be met as asked: impossible dates, no time, or more than a day holds. */
import { describe, expect, it } from 'vitest';
import { timelineStarts } from '../../../shared/engine/index.ts';
import { suggestAlternatives } from './alternatives.ts';
import { generateTrip } from './generate.ts';
import { parseTripText } from './parse.ts';
import { verifyTrip } from './recheck.ts';
import { refineTrip } from './refine.ts';
import { cleanName } from './text.ts';
import {
  collect,
  drafts,
  fakePlaces,
  live,
  plan,
  planRequest,
  romePlaces,
  scriptedModel,
  stop,
  stopsOf,
  testDeps,
} from './testkit.ts';

const rome = (names: string[]) =>
  testDeps({ llm: scriptedModel(drafts([names.map((n) => stop(n))])), places: fakePlaces(romePlaces()) });

describe('a request that cannot be right', () => {
  it.each([{ startDate: '2027-02-30' }, { startDate: '2027-13-01' }, { destination: '   ' }])(
    'is refused before any work: %o',
    async (input) => {
      const run = collect((emit) => generateTrip(testDeps(), planRequest(input), emit, live()));
      await expect(run).rejects.toMatchObject({ code: 'bad_request' });
    },
  );

  it('is refused for a stored trip with an impossible date too', async () => {
    const { itinerary } = await plan({}, { deps: rome(['Pantheon']) });
    const broken = { ...itinerary, days: itinerary.days.map((d) => ({ ...d, date: '2027-02-30' })) };
    const activityId = broken.days[0]?.activities[0]?.id ?? '';
    const calls = [
      verifyTrip(testDeps(), { itinerary: broken }, live()),
      suggestAlternatives(testDeps(), { itinerary: broken, activityId }, live()),
      collect((emit) => refineTrip(testDeps(), { itinerary: broken, instruction: 'x' }, emit, live())),
    ];
    for (const call of calls) await expect(call).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('falls back to the server’s date when the client sends an impossible one', async () => {
    const { draft } = await parseTripText(testDeps(), { text: 'Rome tomorrow', today: '2027-02-30' }, live());
    expect(draft.startDate).toBe('2027-03-02');
  });
});

describe('more, or less, than the time allows', () => {
  it('returns an empty day, not an error, when arrival and departure leave no time', async () => {
    const { itinerary, changeSummary } = await plan(
      {
        logistics: {
          arrival: { type: 'flight', location: 'FCO', time: '23:50' },
          departure: { type: 'flight', location: 'FCO', time: '00:30' },
          accommodation: { name: '', address: '' },
        },
      },
      { deps: rome([]) },
    );
    expect(stopsOf(itinerary)).toEqual([]);
    expect(changeSummary).toContain('leave no time');
  });

  it('shortens visits rather than drop a must-see or stack stops at midnight', async () => {
    const names = romePlaces()
      .slice(0, 7)
      .map((p) => p.name);
    const { itinerary, changeSummary } = await plan(
      { mustVisit: names.join(', '), preferences: { dayStart: '09:00', dayEnd: '17:00' } },
      { deps: rome(names) },
    );
    const [day] = itinerary.days;
    expect(day?.activities.map((a) => a.title).sort()).toEqual([...names].sort());
    const starts = timelineStarts(day?.activities ?? []) as number[];
    day?.activities.forEach((a, i) => {
      expect((starts[i] ?? 0) + a.durationMinutes).toBeLessThanOrEqual(17 * 60);
    });
    expect(changeSummary).toContain('Shortened visits on day 1');
  });

  it('keeps price and hours claims out of names', () => {
    expect(cleanName('Colosseum (€18, open 9:00-19:00)')).toBe('Colosseum');
    expect(cleanName('Santa Maria (Trastevere)')).toBe('Santa Maria (Trastevere)');
  });
});
