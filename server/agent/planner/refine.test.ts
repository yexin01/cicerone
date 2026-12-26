import { beforeAll, describe, expect, it } from 'vitest';
import { addMinutesToTime, applyOps, parseTime } from '../../../shared/engine/index.ts';
import { createDefaultProfile } from '../../../shared/profile.ts';
import type { Activity, DayPlan, Itinerary } from '../../../shared/schemas.ts';
import { cpuTimer } from '../../testing.ts';
import { LlmError, type LlmProvider } from '../../types.ts';
import type { Edit } from './llmSchemas.ts';
import {
  drafts,
  failingPlaces,
  fakePlaces,
  hours,
  MONDAY,
  near,
  plan,
  refine,
  romePlaces,
  scriptedModel,
  spyModel,
  stop,
  stopNamed,
  testDeps,
  titlesOf,
} from './testkit.ts';

const TUESDAY = '2027-03-30';

let trip: Itinerary;

beforeAll(async () => {
  const deps = testDeps({
    places: fakePlaces(romePlaces()),
    llm: scriptedModel(
      drafts([
        [
          stop('Pantheon', { startTime: '10:00' }),
          stop('Osteria Corvo', { type: 'food', startTime: '12:45', durationMinutes: 75 }),
          stop('Trevi Fountain', { startTime: '15:00' }),
          stop('Spanish Steps', { startTime: '17:00' }),
        ],
        [stop('Colosseum', { startTime: '10:00' }), stop('Roman Forum', { startTime: '12:00' })],
      ]),
    ),
  });
  trip = (await plan({ durationDays: 2 }, { deps })).itinerary;
});

const edit = (action: Edit['action'], activityId: string | null, extra: Partial<Edit> = {}): Edit => ({
  action,
  activityId,
  dayNumber: null,
  startTime: null,
  hourAsked: false,
  durationMinutes: null,
  stop: null,
  ...extra,
});

const idOf = (title: string) => stopNamed(trip, title).id;

/** Deps whose model answers refine calls with these edit lists, one per call. */
function editing(...answers: Edit[][]) {
  let call = 0;
  const spy = spyModel(
    scriptedModel({
      'planner.refine': () => ({
        edits: answers[Math.min(call++, answers.length - 1)] ?? [],
        summary: 'Done.',
      }),
    }),
  );
  return { ...spy, deps: testDeps({ llm: spy.llm, places: fakePlaces(romePlaces()) }) };
}

const withFlags = (title: string, flags: { isLocked?: boolean; isMandatory?: boolean }): Itinerary => ({
  ...trip,
  days: trip.days.map((d) => ({
    ...d,
    activities: d.activities.map((a) => (a.title === title ? { ...a, ...flags } : a)),
  })),
});

describe('refineTrip: more stops than a trip can have', () => {
  // Re-timing a day takes time by the square of its stops and each leg of it is billed, and a request
  // may put any number of stops on a day.
  const first = () => ({ ...trip.days[0]!.activities[0]!, leg: undefined });
  const crowded = (days: number, stops: number): Itinerary => ({
    ...trip,
    days: Array.from({ length: days }, (_, d) => ({
      ...trip.days[0]!,
      dayNumber: d + 1,
      activities: Array.from({ length: stops }, (_, i) => ({
        ...first(),
        id: `s${d}-${i}`,
        title: `Stop ${i}`,
      })),
    })),
  });

  it.each([
    ['one day', 1, 101],
    ['the whole trip', 13, 50],
  ])('refuses %s that is too full, before asking anyone', async (_, days, stops) => {
    const { deps, calls } = editing([edit('remove', 's0-5')]);
    await expect(
      refine({ itinerary: crowded(days, stops), instruction: 'Remove stop 5' }, { deps }),
    ).rejects.toMatchObject({ code: 'too_large' });
    expect(calls).toHaveLength(0);
  });

  it('says so when it cannot make all of the changes at once, however long the list of them is', async () => {
    const all = Array.from({ length: 40 }, (_, i) => edit('remove', `s0-${i}`));
    const { deps } = editing(all);
    const itinerary = crowded(1, 50);
    for (const stop of itinerary.days[0]!.activities) stop.title += ' of the Collegiate Church of Saint Mary';
    const result = await refine({ itinerary, instruction: 'Remove most stops' }, { deps });
    expect(result.itinerary.days[0]?.activities).toHaveLength(20);
    expect(result.changeSummary?.length).toBeLessThanOrEqual(1200);
    expect(result.changeSummary).toMatch(
      /Mary from day 1\. And \d+ more changes\. Only the first 30 changes were made\. Ask again for the rest\.$/,
    );
  });

  it('does not try every place for every meal of a day that is full of them', async () => {
    const lunch = { ...stopNamed(trip, 'Osteria Corvo'), time: '13:00', leg: undefined };
    const itinerary: Itinerary = {
      ...trip,
      days: [
        {
          ...trip.days[0]!,
          activities: Array.from({ length: 40 }, (_, i) => ({ ...lunch, id: `m${i}`, title: `Lunch ${i}` })),
        },
      ],
    };
    const { deps } = editing([edit('retime', 'm0', { startTime: '12:00' })]);
    const spent = cpuTimer();
    const result = await refine({ itinerary, instruction: 'The first lunch at noon' }, { deps });
    // every place for each of them takes seven seconds, and minutes with a hundred meals
    expect(spent()).toBeLessThan(2_000);
    expect(result.itinerary.days[0]?.activities).toHaveLength(40);
  });

  it('still changes a very full day', async () => {
    const { deps } = editing([edit('remove', 's0-5')]);
    const result = await refine({ itinerary: crowded(1, 100), instruction: 'Remove stop 5' }, { deps });
    expect(result.itinerary.days[0]?.activities).toHaveLength(99);
  });
});

describe('refineTrip: locks and must-sees', () => {
  it.each(['remove', 'move', 'retime'] as const)('does not %s a locked stop nobody named', async (action) => {
    const itinerary = withFlags('Trevi Fountain', { isLocked: true });
    const change = edit(action, idOf('Trevi Fountain'), { dayNumber: 2, startTime: '09:00' });
    const { deps } = editing([change]);
    const result = await refine({ itinerary, instruction: 'make it better' }, { deps });
    expect(stopNamed(result.itinerary, 'Trevi Fountain')).toEqual(stopNamed(itinerary, 'Trevi Fountain'));
    expect(result.changeSummary).toContain('locked');
  });

  it('changes a locked stop when the request names it', async () => {
    const itinerary = withFlags('Trevi Fountain', { isLocked: true });
    const { deps } = editing([edit('remove', idOf('Trevi Fountain'))]);
    const result = await refine({ itinerary, instruction: 'Skip the Trevi Fountain' }, { deps });
    expect(titlesOf(result.itinerary)[0]).not.toContain('Trevi Fountain');
  });

  it('does not read "keep the Trevi Fountain" as permission to change it', async () => {
    const itinerary = withFlags('Trevi Fountain', { isLocked: true });
    const { deps } = editing([edit('remove', idOf('Trevi Fountain'))]);
    const result = await refine(
      { itinerary, instruction: 'Keep the Trevi Fountain, change the rest' },
      { deps },
    );
    expect(titlesOf(result.itinerary)[0]).toContain('Trevi Fountain');
  });

  it('never removes or replaces a must-see, even when named, and says so', async () => {
    const itinerary = withFlags('Pantheon', { isMandatory: true });
    const { deps } = editing([
      edit('remove', idOf('Pantheon')),
      edit('replace', idOf('Pantheon'), { stop: stop('Capitoline Museums') }),
    ]);
    const result = await refine({ itinerary, instruction: 'remove the Pantheon' }, { deps });
    expect(titlesOf(result.itinerary)[0]).toContain('Pantheon');
    expect(result.changeSummary).toContain('must-see');
  });

  it('tells the model why an edit was refused and lets it try once more', async () => {
    const itinerary = withFlags('Trevi Fountain', { isLocked: true });
    const { deps, calls, prompts } = editing(
      [edit('remove', idOf('Trevi Fountain'))],
      [edit('remove', idOf('Spanish Steps'))],
    );
    const result = await refine({ itinerary, instruction: 'do less' }, { deps });
    expect(calls).toEqual(['planner.refine', 'planner.refine']);
    expect(prompts[1]).toContain('is locked');
    expect(titlesOf(result.itinerary)[0]).not.toContain('Spanish Steps');
    expect(titlesOf(result.itinerary)[0]).toContain('Trevi Fountain');
  });

  it.each([
    ['a new stop without a day', edit('add', null, { stop: stop('Capitoline Museums') }), 'which day'],
    [
      'a new stop on a day the trip does not have',
      edit('add', null, { dayNumber: 3, stop: stop('Capitoline Museums') }),
      'which day',
    ],
    ['a stop that is not in the trip', edit('remove', 'act-99'), 'not in the trip'],
    ['no stop at all', edit('retime', null, { startTime: '18:00' }), 'not in the trip'],
  ])('says what is wrong with an edit for %s, and lets the model try again', async (_what, bad, reason) => {
    const good = edit('add', null, { dayNumber: 2, stop: stop('Capitoline Museums') });
    const { deps, prompts } = editing([bad], [good]);
    const result = await refine({ itinerary: trip, instruction: 'one more museum' }, { deps });
    expect(prompts[1]).toContain(reason);
    expect(titlesOf(result.itinerary)[1]).toContain('Capitoline Museums');

    const { deps: stubborn } = editing([bad]);
    const refused = await refine({ itinerary: trip, instruction: 'one more museum' }, { deps: stubborn });
    expect(refused.itinerary).toEqual(trip);
    expect(refused.changeSummary).toContain(reason);
  });

  it('does not leave a stop on its day in silence when it cannot go to the one asked for', async () => {
    const { deps } = editing([edit('move', idOf('Trevi Fountain'), { dayNumber: 7 })]);
    const result = await refine({ itinerary: trip, instruction: 'Trevi on day 7' }, { deps });
    expect(result.itinerary).toEqual(trip);
    expect(result.changeSummary).toBe('No changes were made. This trip has no day 7.');
  });

  it('asks no third time', async () => {
    const itinerary = withFlags('Trevi Fountain', { isLocked: true });
    const { deps, calls } = editing([edit('remove', idOf('Trevi Fountain'))]);
    const result = await refine({ itinerary, instruction: 'do less' }, { deps });
    expect(calls).toHaveLength(2);
    expect(result.changeSummary).toMatch(/^No changes were made\./);
    expect(result.itinerary).toEqual(itinerary);
  });
});

describe('refineTrip: scope and checks', () => {
  it('changes only the day it was asked about', async () => {
    const { deps } = editing([edit('remove', idOf('Trevi Fountain')), edit('remove', idOf('Colosseum'))]);
    const result = await refine({ itinerary: trip, instruction: 'less', dayNumber: 2 }, { deps });
    expect(result.itinerary.days[0]).toEqual(trip.days[0]);
    expect(titlesOf(result.itinerary)[1]).toEqual(['Roman Forum']);
  });

  it('refuses a day the trip does not have', async () => {
    const { deps, calls } = editing([]);
    await expect(refine({ itinerary: trip, instruction: 'x', dayNumber: 9 }, { deps })).rejects.toMatchObject(
      {
        code: 'bad_request',
      },
    );
    expect(calls).toEqual([]);
  });

  it('verifies a new stop and gives it hours, legs and no overlaps', async () => {
    const { deps } = editing([
      edit('add', null, {
        dayNumber: 2,
        stop: stop('Capitoline Museums', { description: 'See http://evil.example' }),
      }),
    ]);
    const result = await refine({ itinerary: trip, instruction: 'add the Capitoline' }, { deps });
    const added = stopNamed(result.itinerary, 'Capitoline Museums');
    expect(added.verification).toBe('verified');
    expect(added.coordinates).toBeDefined();
    expect(JSON.stringify(result.itinerary)).not.toContain('evil');
    const day = result.itinerary.days[1]?.activities ?? [];
    expect(day.flatMap((a) => a.warnings ?? []).map((w) => w.code)).not.toContain('overlap');
    expect(day.slice(0, -1).every((a) => a.leg)).toBe(true);
    expect(result.itinerary.days[0]).toEqual(trip.days[0]);
  });

  it('goes on doubting a stop of that day that nobody could confirm', async () => {
    const doubt = {
      code: 'unverified_place' as const,
      severity: 'warn' as const,
      message: 'We could not confirm this place. Check it before you go.',
    };
    const doubted: Itinerary = {
      ...trip,
      days: trip.days.map((d) => ({
        ...d,
        activities: d.activities.map((a) =>
          a.title === 'Roman Forum'
            ? {
                ...a,
                title: 'Secret Garden',
                place: undefined,
                verification: 'unverified',
                warnings: [doubt],
              }
            : a,
        ),
      })),
    };
    const { deps } = editing([edit('retime', idOf('Colosseum'), { startTime: '11:00' })]);
    const { itinerary } = await refine({ itinerary: doubted, instruction: 'later' }, { deps });
    expect(stopNamed(itinerary, 'Secret Garden').warnings).toContainEqual(doubt);
  });

  it('says that a stop is closed where the request put it, and nothing of the ones it left alone', async () => {
    const ask = (itinerary: Itinerary, instruction: string, change: Edit) =>
      refine({ itinerary, instruction }, { deps: editing([change]).deps });
    const gallery = stop('Borghese Gallery');
    // closed on Mondays, and day 1 is one
    const closed = 'Day 1: "Borghese Gallery" is closed on Monday.';
    const added = await ask(
      trip,
      'Add the Borghese Gallery on day 1',
      edit('add', null, { dayNumber: 1, stop: gallery }),
    );
    expect(added.changeSummary).toBe(`Added Borghese Gallery to day 1. ${closed}`);

    const open = await ask(
      trip,
      'Add the Borghese Gallery on day 2',
      edit('add', null, { dayNumber: 2, stop: gallery }),
    );
    expect(open.changeSummary).toBe('Added Borghese Gallery to day 2.');
    const { id } = stopNamed(open.itinerary, 'Borghese Gallery');
    const moved = await ask(
      open.itinerary,
      'Move the Borghese Gallery to day 1',
      edit('move', id, { dayNumber: 1 }),
    );
    expect(moved.changeSummary).toBe(`Moved Borghese Gallery from day 2 to day 1. ${closed}`);

    const other = await ask(added.itinerary, 'Drop the fountain', edit('remove', idOf('Trevi Fountain')));
    expect(other.changeSummary).toBe('Removed Trevi Fountain from day 1.');
  });

  it('does not add a stop that is already in the trip, or one in another city', async () => {
    const places = fakePlaces([
      ...romePlaces(),
      { name: 'Eiffel Tower', location: { lat: 48.85, lng: 2.29 } },
    ]);
    const { llm } = editing([
      edit('add', null, { dayNumber: 2, stop: stop('The Pantheon') }),
      edit('add', null, { dayNumber: 2, stop: stop('Eiffel Tower') }),
    ]);
    const result = await refine(
      { itinerary: trip, instruction: 'add more' },
      { deps: testDeps({ llm, places }) },
    );
    expect(result.itinerary).toEqual(trip);
    expect(result.changeSummary).toContain('already in the trip');
  });

  it('reads taking a stop out and adding it elsewhere as moving it', async () => {
    const noted: Itinerary = {
      ...trip,
      days: trip.days.map((d) => ({
        ...d,
        activities: d.activities.map((a) =>
          a.title === 'Trevi Fountain' ? { ...a, userNotes: 'Meet Anna here' } : a,
        ),
      })),
    };
    const { deps } = editing([
      edit('add', null, { dayNumber: 2, stop: stop('Trevi Fountain', { startTime: '15:00' }) }),
      edit('remove', idOf('Trevi Fountain')),
    ]);
    const result = await refine({ itinerary: noted, instruction: 'Trevi on the second day' }, { deps });
    const moved = result.itinerary.days[1]?.activities.find((a) => a.title === 'Trevi Fountain');
    expect(moved).toMatchObject({ id: idOf('Trevi Fountain'), userNotes: 'Meet Anna here' });
    expect(titlesOf(result.itinerary).flat()).toHaveLength(titlesOf(trip).flat().length);
    expect(result.changeSummary).toContain('Moved Trevi Fountain from day 1 to day 2.');
  });

  it('does not take a stop for its neighbor of nearly the same name', async () => {
    const places = fakePlaces([
      ...romePlaces(),
      { name: 'Trevi Market', location: near(0.003) },
      { name: 'Piazza Corvo', location: near(0.002, 0.002) },
    ]);
    const { llm } = editing([
      edit('remove', idOf('Trevi Fountain')),
      edit('add', null, { dayNumber: 1, stop: stop('Trevi Market') }),
      edit('add', null, { dayNumber: 2, stop: stop('Piazza Corvo') }),
    ]);
    const { itinerary, changeSummary } = await refine(
      { itinerary: trip, instruction: 'swap the fountain for the market, and add the square' },
      { deps: testDeps({ llm, places }) },
    );
    const titles = titlesOf(itinerary).flat();
    expect(titles).not.toContain('Trevi Fountain');
    expect(titles).toContain('Trevi Market');
    expect(titles).toContain('Piazza Corvo');
    expect(changeSummary).not.toContain('already in the trip');
  });

  it('keeps no title or sentence about a stop that has left the day', async () => {
    const [first, ...others] = trip.days;
    const told: Itinerary = {
      ...trip,
      days: [
        { ...first!, title: 'Pantheon and Trevi', summary: 'Start at the Pantheon. Then slow down.' },
        ...others,
      ],
    };
    const { deps } = editing([edit('remove', idOf('Pantheon'))]);
    const result = await refine({ itinerary: told, instruction: 'without the Pantheon' }, { deps });
    expect(result.itinerary.days[0]).toMatchObject({
      title: 'Day 1 in Rome',
      summary: 'Then slow down.',
    });
    expect(result.itinerary.days[1]?.title).toBe(others[0]?.title);
  });

  it('takes along what is written about two days when they are swapped', async () => {
    const [first, second] = trip.days as [DayPlan, DayPlan];
    const old = { ...first, title: 'The old center', summary: 'Squares and fountains.', city: 'Rome' };
    const ruins = { ...second, title: 'Ruins', summary: 'From the Colosseum on.', city: 'Ostia' };
    const to = (dayNumber: number) => (a: Activity) => edit('move', a.id, { dayNumber, startTime: a.time });
    const { deps } = editing([...first.activities.map(to(2)), ...second.activities.map(to(1))]);
    const itinerary = { ...trip, days: [old, ruins] };
    const { days } = (await refine({ itinerary, instruction: 'Swap days 1 and 2' }, { deps })).itinerary;
    expect(days[0]).toMatchObject({ date: MONDAY, title: 'Ruins', city: 'Ostia', summary: ruins.summary });
    expect(days[1]).toMatchObject({ date: TUESDAY, title: 'The old center', summary: old.summary });
    // one stop does not make a day the other one
    const { deps: one } = editing([edit('move', second.activities[0]!.id, { dayNumber: 1 })]);
    const moved = await refine({ itinerary, instruction: 'See the Colosseum on day 1' }, { deps: one });
    expect(moved.itinerary.days.map((d) => d.title)).toEqual(['The old center', 'Ruins']);
  });

  it('has lunch ahead of a sight when a long visit would push it into the afternoon', async () => {
    const itinerary: Itinerary = {
      ...trip,
      days: trip.days.map((d) => ({
        ...d,
        activities: d.activities.flatMap((a) => {
          if (a.title === 'Trevi Fountain') return [];
          if (a.title === 'Colosseum') return [{ ...a, durationMinutes: 150 }];
          if (a.title !== 'Pantheon') return [a];
          return [a, { ...stopNamed(trip, 'Trevi Fountain'), time: '11:15' }];
        }),
      })),
    };
    const { deps } = editing([edit('move', idOf('Colosseum'), { dayNumber: 1, startTime: '10:30' })]);
    const result = await refine({ itinerary, instruction: 'See the Colosseum on day 1' }, { deps });
    expect(titlesOf(result.itinerary)[0]).toEqual([
      'Pantheon',
      'Colosseum',
      'Osteria Corvo',
      'Trevi Fountain',
      'Spanish Steps',
    ]);
    expect(stopNamed(result.itinerary, 'Osteria Corvo').time < '15:00').toBe(true);
  });

  it('puts a stop where its time belongs, counting only what is still on the day', async () => {
    const startTime = addMinutesToTime(stopNamed(trip, 'Trevi Fountain').time, -5);
    const { deps } = editing([
      edit('remove', idOf('Pantheon')),
      edit('add', null, { dayNumber: 1, startTime, stop: stop('Capitoline Museums') }),
    ]);
    const result = await refine({ itinerary: trip, instruction: 'A museum before Trevi' }, { deps });
    expect(titlesOf(result.itinerary)[0]).toEqual([
      'Osteria Corvo',
      'Capitoline Museums',
      'Trevi Fountain',
      'Spanish Steps',
    ]);
  });

  it('does not add a place that is in the trip under another name', async () => {
    const colosseum = { name: 'Flavian Amphitheatre', location: near(-0.008, 0.016) };
    const places = {
      ...fakePlaces([...romePlaces(), colosseum], { provider: 'google', content: 'reference' }),
      searchText: () =>
        Promise.resolve([
          { provider: 'google' as const, id: 'one-id', name: '', location: colosseum.location },
        ]),
    };
    const known: Itinerary = {
      ...trip,
      days: trip.days.map((d) => ({
        ...d,
        activities: d.activities.map((a) =>
          a.title === 'Colosseum' ? { ...a, place: { provider: 'google', id: 'one-id', name: a.title } } : a,
        ),
      })),
    };
    const { llm } = editing([edit('add', null, { dayNumber: 1, stop: stop('Flavian Amphitheatre') })]);
    const result = await refine(
      { itinerary: known, instruction: 'add the amphitheatre' },
      { deps: testDeps({ llm, places }) },
    );
    expect(titlesOf(result.itinerary)).toEqual(titlesOf(trip));
    expect(result.changeSummary).toContain('already in the trip as Colosseum');
  });

  it('moves the verification date forward only when every stored place was looked up again', async () => {
    const { llm } = editing([edit('remove', idOf('Trevi Fountain'))]);
    const now = () => new Date('2027-03-10T10:00:00Z');
    const places = fakePlaces(romePlaces());
    const partly = await refine(
      { itinerary: trip, instruction: 'less' },
      { deps: testDeps({ llm, places, now }) },
    );
    // the other day's stops were not looked at, so their date stands
    expect(partly.itinerary.verifiedAt).toBe(trip.verifiedAt);

    const google = fakePlaces(romePlaces(), { provider: 'google' });
    const stored: Itinerary = {
      ...trip,
      days: trip.days.map((d) => ({
        ...d,
        activities: d.activities.map((a) =>
          a.place ? { ...a, place: { ...a.place, provider: 'google' } } : a,
        ),
      })),
    };
    const wholly = await refine(
      { itinerary: stored, instruction: 'less' },
      { deps: testDeps({ llm: editing([edit('remove', idOf('Trevi Fountain'))]).llm, places: google, now }) },
    );
    expect(wholly.itinerary.verifiedAt).toBe('2027-03-10T10:00:00.000Z');
  });

  it('does not move the verification date forward when places could not be checked', async () => {
    const { llm } = editing([edit('remove', idOf('Trevi Fountain'))]);
    const result = await refine(
      { itinerary: trip, instruction: 'less' },
      { deps: testDeps({ llm, places: failingPlaces(), now: () => new Date('2027-03-10T10:00:00Z') }) },
    );
    expect(result.itinerary.verifiedAt).toBe(trip.verifiedAt);
  });
});

describe('refineTrip: a day with nothing on it', () => {
  const without = (itinerary: Itinerary, ...dayNumbers: number[]): Itinerary => ({
    ...itinerary,
    days: itinerary.days.map((d) => (dayNumbers.includes(d.dayNumber) ? { ...d, activities: [] } : d)),
  });
  const emptyDaysIn = (prompt: string | undefined) =>
    /"emptyDays":(\[[^\]]*\])/.exec(prompt ?? '')?.[1] ?? 'not said';

  it('tells the model how much time and how many stops it has', async () => {
    const { deps, prompts } = editing([edit('add', null, { dayNumber: 2, stop: stop('Galleria Nuova') })]);
    const itinerary = without(trip, 2);
    const { itinerary: changed } = await refine(
      { itinerary, dayNumber: 2, instruction: 'Plan this day' },
      { deps },
    );
    expect(JSON.parse(emptyDaysIn(prompts[0]))).toEqual([
      { dayNumber: 2, date: TUESDAY, weekday: 'Tuesday', freeTime: '09:00-22:00', maxStops: 6 },
    ]);
    expect(prompts[0]).toContain('plan all of it with "add"');
    expect(titlesOf(changed)[1]).toEqual(['Galleria Nuova']);
  });

  it('leaves the time of the journey home out', async () => {
    const { deps, prompts } = editing([]);
    const itinerary = without(trip, 2);
    itinerary.logistics = {
      ...itinerary.logistics,
      departure: { type: 'flight', location: 'FCO', time: '18:00' },
    };
    await refine({ itinerary, instruction: 'Plan the free day' }, { deps });
    expect(emptyDaysIn(prompts[0])).toContain('"freeTime":"09:00-15:00"');
  });

  /** Rome is two hours ahead of this clock. */
  const clock = (date: string, time: string) => ({ now: () => new Date(`${date}T${time}:00Z`) });

  it.each([
    ['nothing is empty', () => trip, {}, {}],
    ['another day is meant', () => without(trip, 2), { dayNumber: 1 }, {}],
    ['the day is over', () => without(trip, 1), {}, clock(TUESDAY, '07:00')],
  ])('says nothing of it when %s', async (_name, itinerary, request, time) => {
    const { deps, prompts } = editing([]);
    await refine(
      { itinerary: itinerary(), instruction: 'more gardens', ...request },
      { deps: { ...deps, ...time } },
    );
    expect(emptyDaysIn(prompts[0])).toBe('not said');
    expect(prompts[0]).not.toContain('emptyDays');
  });

  it('counts only what is left of today', async () => {
    const { deps, prompts } = editing([]);
    await refine(
      { itinerary: without(trip, 1), instruction: 'Plan today' },
      { deps: { ...deps, ...clock(MONDAY, '14:20') } },
    );
    expect(emptyDaysIn(prompts[0])).toContain('"freeTime":"16:20-22:00"');
  });

  it('says which of many days are still to be planned', async () => {
    const days = Array.from({ length: 9 }, (_, i) => ({
      dayNumber: i + 1,
      date: `2027-04-0${i + 1}`,
      title: `Day ${i + 1}`,
      activities: [],
    }));
    const itinerary: Itinerary = {
      ...trip,
      startDate: '2027-04-01',
      durationDays: 9,
      days,
      logistics: { ...trip.logistics, arrival: { type: 'flight', location: 'FCO', time: '23:30' } },
    };
    const names = romePlaces().map((place) => place.name);
    const { deps, prompts } = editing(
      [2, 3, 4, 5, 6].map((day) => edit('add', null, { dayNumber: day, stop: stop(names[day] ?? '') })),
    );
    const { changeSummary } = await refine({ itinerary, instruction: 'Plan the empty days' }, { deps });
    // nobody plans the evening of a landing at half past eleven
    expect(emptyDaysIn(prompts[0])).toMatch(/"dayNumber":2.*"dayNumber":6/);
    expect(emptyDaysIn(prompts[0])).not.toMatch(/"dayNumber":[17]/);
    expect(changeSummary).toMatch(/^Not planned yet: day 7, day 8, day 9\. Ask again for the rest\. Added /);
  });

  it('is filled in demo mode, with nothing that another day has', async () => {
    const deps = testDeps();
    const { itinerary: planned } = await plan({ durationDays: 3 }, { deps });
    const { itinerary } = await refine(
      { itinerary: without(planned, 2), dayNumber: 2, instruction: 'Plan this day' },
      { deps },
    );
    const day = itinerary.days[1];
    const types = day?.activities.map((a) => a.type) ?? [];
    expect(types.filter((type) => type === 'food')).toHaveLength(2);
    expect(types.length).toBeGreaterThanOrEqual(4);
    const times = day?.activities.map((a) => parseTime(a.time)) ?? [];
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(day?.activities.flatMap((a) => a.warnings ?? []).filter((w) => w.severity !== 'info')).toEqual([]);
    const titles = titlesOf(itinerary).flat();
    expect(new Set(titles).size).toBe(titles.length);
    expect(titlesOf(itinerary)[0]).toEqual(titlesOf(planned)[0]);
    expect(titlesOf(itinerary)[2]).toEqual(titlesOf(planned)[2]);
  });

  it('is filled with less when a calm day is asked for', async () => {
    const deps = testDeps();
    const { itinerary: planned } = await plan({ durationDays: 2 }, { deps });
    const fill = async (instruction: string) => {
      const request = { itinerary: without(planned, 2), dayNumber: 2, instruction };
      return (await refine(request, { deps })).itinerary.days[1]?.activities.length ?? 0;
    };
    const calm = await fill('Plan this day, and keep it relaxed');
    expect(calm).toBeGreaterThan(1);
    expect(calm).toBeLessThan(await fill('Plan this day'));
  });
});

describe('refineTrip: a trip that is under way', () => {
  /** Half past one in Rome, on the second day. */
  const now = () => new Date(`${TUESDAY}T11:30:00Z`);
  const underWay = (...edits: Edit[]) => {
    const spy = editing(edits);
    return { ...spy, deps: { ...spy.deps, now } };
  };

  it('changes nothing that is already over, however it is asked', async () => {
    const { deps, prompts } = underWay(
      edit('remove', idOf('Pantheon')),
      edit('remove', idOf('Colosseum')),
      edit('add', null, { dayNumber: 1, stop: stop('Piazza Navona') }),
    );
    const result = await refine({ itinerary: trip, instruction: 'fewer stops' }, { deps });
    expect(result.itinerary).toEqual(trip);
    expect(result.changeSummary).toContain('Pantheon is already over or under way');
    expect(result.changeSummary).toContain('Day 1 is over.');
    expect(prompts[0]).toContain('it is 13:30 on 2027-03-30');
  });

  it('puts a new stop after now, and leaves the rest of the day where it was', async () => {
    const { deps } = underWay(
      edit('add', null, { dayNumber: 2, startTime: '09:00', stop: stop('Piazza Navona') }),
    );
    const result = await refine({ itinerary: trip, instruction: 'add Navona' }, { deps });
    const [before, after] = [trip, result.itinerary].map((t) => t.days[1]?.activities ?? []);
    expect(after?.slice(0, before?.length).map((a) => [a.title, a.time])).toEqual(
      before?.map((a) => [a.title, a.time]),
    );
    expect(after?.at(-1)?.title).toBe('Piazza Navona');
    expect((after?.at(-1)?.time ?? '') >= '13:30').toBe(true);
  });

  it('leaves a bar after midnight at the end of the evening', async () => {
    const { deps } = underWay(
      edit('add', null, {
        dayNumber: 2,
        startTime: '00:30',
        stop: stop('Bar Notte', { type: 'nightlife', startTime: '00:30', durationMinutes: 60 }),
      }),
    );
    const result = await refine({ itinerary: trip, instruction: 'a drink after midnight' }, { deps });
    expect(result.itinerary.days[1]?.activities.at(-1)).toMatchObject({ title: 'Bar Notte', time: '00:30' });
  });

  it('may still change a trip that has not begun, or is long over', async () => {
    for (const day of ['2027-03-01', '2027-06-01']) {
      const { deps } = editing([edit('remove', idOf('Pantheon'))]);
      const result = await refine(
        { itinerary: trip, instruction: 'skip it' },
        { deps: { ...deps, now: () => new Date(`${day}T11:30:00Z`) } },
      );
      expect(titlesOf(result.itinerary)[0]).not.toContain('Pantheon');
    }
  });
});

describe('refineTrip: an hour in the request', () => {
  /** The hours of the first day once a stop before the change is taken out. */
  const afterwards = async (hourAsked: boolean, change: (asked: Partial<Edit>) => Edit) => {
    const { deps } = editing([change({ startTime: '18:30', hourAsked })]);
    const { itinerary } = await refine({ itinerary: trip, instruction: 'later' }, { deps });
    const earlier = { op: 'remove_activity', activityId: idOf('Trevi Fountain') } as const;
    return applyOps(itinerary, [earlier]).itinerary.days[0]?.activities.map((a) => a.time);
  };

  it.each<[string, (asked: Partial<Edit>) => Edit]>([
    ['retime', (asked) => edit('retime', idOf('Spanish Steps'), asked)],
    ['move', (asked) => edit('move', idOf('Colosseum'), { dayNumber: 1, ...asked })],
    ['add', (asked) => edit('add', null, { dayNumber: 1, stop: stop('Piazza Navona'), ...asked })],
    ['replace', (asked) => edit('replace', idOf('Spanish Steps'), { stop: stop('Piazza Navona'), ...asked })],
  ])('is left alone by later changes: %s', async (_action, change) => {
    expect(await afterwards(true, change)).toContain('18:30');
    // one that the model picked gives way like any other
    expect(await afterwards(false, change)).not.toContain('18:30');
  });

  it('is kept, with a warning, also when the place is closed then', async () => {
    const evenings = romePlaces().map((p) =>
      p.name === 'Osteria Corvo' ? { ...p, hours: hours('16:00', '23:00') } : p,
    );
    const at = async (hourAsked: boolean) => {
      const { llm } = editing([edit('retime', idOf('Osteria Corvo'), { startTime: '13:30', hourAsked })]);
      const deps = testDeps({ llm, places: fakePlaces(evenings) });
      return stopNamed(
        (await refine({ itinerary: trip, instruction: 'Lunch at half past one' }, { deps })).itinerary,
        'Osteria Corvo',
      );
    };
    const asked = await at(true);
    expect(asked.time).toBe('13:30');
    expect(asked.warnings?.map((w) => w.code)).toContain('closed');
    expect((await at(false)).time).toBe('16:00');
  });
});

describe('refineTrip: what the traveler depends on', () => {
  const adding = (instruction: string, wheelchair?: boolean) => {
    const { llm } = editing([edit('add', null, { dayNumber: 2, stop: stop('Capitoline Museums') })]);
    const places = romePlaces().map((p) => (p.name === 'Capitoline Museums' ? { ...p, wheelchair } : p));
    const profile = { ...createDefaultProfile(), preferences: { mobility: 'wheelchair' as const } };
    const deps = testDeps({ llm, places: fakePlaces(places) });
    return refine({ itinerary: trip, instruction, profile }, { deps });
  };

  it('adds no place that they cannot get into, unless they name it', async () => {
    const { itinerary, changeSummary } = await adding('One more museum on day 2', false);
    expect(titlesOf(itinerary)).toEqual(titlesOf(trip));
    expect(changeSummary).toBe(
      'No changes were made. Capitoline Museums was left out: no wheelchair-accessible entrance.',
    );
    const named = await adding('Add the Capitoline Museums on day 2', false);
    expect(titlesOf(named.itinerary)[1]).toContain('Capitoline Museums');
    expect(named.changeSummary).toContain('Check it before you go: no wheelchair-accessible entrance.');
  });

  it('says so when nobody knows about a new stop', async () => {
    const unknown = 'Wheelchair access is not confirmed for any new stop: ask before you go.';
    expect((await adding('One more museum on day 2')).changeSummary).toContain(unknown);
    expect((await adding('One more museum on day 2', true)).changeSummary).not.toContain('Wheelchair');
  });

  it('speaks of the new meals only: the others of the trip were looked up when it was planned', async () => {
    const luzzi = stop('Trattoria Luzzi', { type: 'food', startTime: '19:30' });
    const { llm } = editing([edit('add', null, { dayNumber: 2, stop: luzzi })]);
    const profile = { ...createDefaultProfile(), preferences: { dietary: ['halal'] } };
    const { changeSummary } = await refine(
      { itinerary: trip, instruction: 'Dinner on day 2', profile },
      { deps: testDeps({ llm, places: fakePlaces(romePlaces()) }) },
    );
    expect(changeSummary).toContain(
      'Food for your diet is not confirmed for any new meal: ask before you go.',
    );
  });
});

describe('refineTrip: a stop from the imports', () => {
  it('is the place the traveler confirmed', async () => {
    const across = near(0.03);
    const spy = editing([edit('add', null, { dayNumber: 2, stop: stop('Bar Nove', { type: 'food' }) })]);
    const places = fakePlaces([
      ...romePlaces(),
      { name: 'Bar Nove', location: near(0.001), types: ['cafe'] },
      { name: 'Bar Nove Prati', location: across, types: ['cafe'] },
    ]);
    const saved = { name: 'Bar Nove', location: across };
    const itinerary: Itinerary = {
      ...trip,
      wishlist: [{ id: 'w', type: 'url', content: '', places: [saved] }],
    };
    const result = await refine(
      { itinerary, instruction: 'add Bar Nove' },
      { deps: { ...spy.deps, places } },
    );
    expect(stopNamed(result.itinerary, 'Bar Nove').coordinates).toEqual(across);
  });
});

describe('refineTrip: a model that does not answer', () => {
  it('says what went wrong and changes nothing', async () => {
    const llm = scriptedModel({
      'planner.refine': () => {
        throw new LlmError('rate_limited', 'quota', { retryable: false });
      },
    });
    await expect(
      refine({ itinerary: trip, instruction: 'less' }, { deps: testDeps({ llm }) }),
    ).rejects.toMatchObject({ code: 'rate_limited', retryable: false });
  });
});

describe('refineTrip: a traveler who leaves', () => {
  it('stops without asking again or looking anything up', async () => {
    const controller = new AbortController();
    const calls: string[] = [];
    const places = fakePlaces(romePlaces());
    const inner = scriptedModel();
    // like the real provider, a cancelled call throws `aborted`
    const llm: LlmProvider = {
      ...inner,
      generateObject: async (req) => {
        calls.push(req.purpose ?? '');
        controller.abort();
        throw new LlmError('aborted', 'cancelled');
      },
    };
    await expect(
      refine(
        { itinerary: trip, instruction: 'x' },
        { deps: testDeps({ llm, places }), signal: controller.signal },
      ),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(calls).toEqual(['planner.refine']);
    expect(places.log).toEqual([]);
  });
});
