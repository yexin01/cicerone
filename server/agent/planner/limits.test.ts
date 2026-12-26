/**
 * Requests that cannot be met as asked: impossible dates, no time, more than a day holds, or services
 * too slow for a request that the host ends after five minutes.
 */
import { describe, expect, it } from 'vitest';
import { timelineStarts } from '../../../shared/engine/index.ts';
import type { LlmProvider } from '../../types.ts';
import { suggestAlternatives } from './alternatives.ts';
import { generateTrip } from './generate.ts';
import { LIMITS, type Limits } from './limits.ts';
import { parseTripText } from './parse.ts';
import { verifyTrip } from './recheck.ts';
import { cleanName } from './text.ts';
import {
  collect,
  drafts,
  fakePlaces,
  live,
  plan,
  planRequest,
  refine,
  romePlaces,
  scriptedModel,
  stop,
  stopsOf,
  testDeps,
} from './testkit.ts';

const rome = (names: string[]) =>
  testDeps({ llm: scriptedModel(drafts([names.map((n) => stop(n))])), places: fakePlaces(romePlaces()) });

describe('a request that cannot be right', () => {
  it.each([
    { startDate: '2027-02-30' },
    { startDate: '2027-13-01' },
    { startDate: '9999-12-30', durationDays: 5 },
    { destination: '   ' },
  ])('is refused before any work: %o', async (input) => {
    const run = collect((emit) => generateTrip(testDeps(), planRequest(input), emit, live()));
    await expect(run).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('is refused for a stored trip with an impossible date too', async () => {
    const { itinerary } = await plan({}, { deps: rome(['Pantheon']) });
    const broken = { ...itinerary, days: itinerary.days.map((d) => ({ ...d, date: '2027-02-30' })) };
    const activityId = broken.days[0]?.activities[0]?.id ?? '';
    const calls = [
      verifyTrip(testDeps(), { itinerary: broken }, live()),
      suggestAlternatives(testDeps(), { itinerary: broken, activityId }, live()),
      refine({ itinerary: broken, instruction: 'x' }),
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

describe('services that never answer', () => {
  const never = () => new Promise<never>(() => undefined);
  const names = romePlaces().map((p) => p.name);
  const days = Array.from({ length: 4 }, (_, i) => names.slice(i * 2, i * 2 + 2).map((name) => stop(name)));
  /** A short run in which every stage may take longer than all of it. */
  const short: Limits = {
    ...LIMITS,
    runMs: 600,
    recheckMs: 300,
    afterDraftMs: 300,
    afterVerifyMs: 150,
    finishMs: 50,
    leastModelMs: 20,
    researchMs: 60,
  };
  const elapsed = async <T>(work: Promise<T>): Promise<{ value: T; ms: number }> => {
    const from = Date.now();
    return { value: await work, ms: Date.now() - from };
  };

  it('do not keep a plan from being delivered in time', async () => {
    const model = scriptedModel(drafts(days));
    const llm: LlmProvider = {
      ...model,
      generateObject: (req) => (req.purpose === 'planner.outline' ? model.generateObject(req) : never()),
    };
    const base = testDeps();
    const deps = testDeps({
      llm,
      places: { ...fakePlaces([]), searchText: never, getDetails: never },
      routing: { ...base.routing, computeLeg: never },
      weather: { ...base.weather, getDaily: never },
      knowledge: { ...base.knowledge, summary: never, travelGuide: never, search: never },
      facts: { ...base.facts, holidays: never, country: never, findCountry: never },
    });
    const { value, ms } = await elapsed(plan({ durationDays: 4 }, { deps, limits: short }));
    expect(ms).toBeLessThan(4 * short.runMs);
    expect(stopsOf(value.itinerary)).toHaveLength(8);
    expect(value.warnings?.map((w) => w.message).join(' ')).toContain('Some places could not be checked');
    // opening the trip checks what there was no time for
    expect(value.itinerary.verifiedAt).toBeUndefined();
  });

  it('leave a re-check with the stops it got to, and it says so', async () => {
    const { itinerary } = await plan(
      { durationDays: 4 },
      { deps: testDeps({ llm: scriptedModel(drafts(days)), places: fakePlaces(romePlaces()) }) },
    );
    expect(itinerary.verifiedAt).toBeDefined();
    const places = fakePlaces(romePlaces());
    let calls = 0;
    const deps = testDeps({
      places: {
        ...places,
        getDetails: (id, options) => (++calls <= 3 ? places.getDetails(id, options) : never()),
      },
    });
    const { value, ms } = await elapsed(verifyTrip(deps, { itinerary }, live(), short));
    expect(ms).toBeLessThan(6 * short.recheckMs);
    expect(value.checks).toHaveLength(8);
    expect(value.checks.filter((c) => c.place)).toHaveLength(3);
    expect(value.tripWarnings.map((w) => w.message).join(' ')).toContain('Some places could not be checked');
    expect(value.verifiedAt).toBeUndefined();
  });
});
