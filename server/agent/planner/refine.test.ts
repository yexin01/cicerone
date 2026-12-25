import { beforeAll, describe, expect, it } from 'vitest';
import type { Itinerary } from '../../../shared/schemas.ts';
import { LlmError, type LlmProvider } from '../../types.ts';
import type { Edit } from './llmSchemas.ts';
import {
  drafts,
  failingPlaces,
  fakePlaces,
  MONDAY,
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
  const first = () => {
    const { leg: _leg, ...plain } = trip.days[0]!.activities[0]!;
    return plain;
  };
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

describe('refineTrip: replanning from now', () => {
  const now = { date: MONDAY, time: '13:30' };

  it('leaves everything up to now exactly as it was', async () => {
    const { deps } = editing([
      edit('remove', idOf('Pantheon')),
      edit('retime', idOf('Osteria Corvo'), { startTime: '18:00' }),
    ]);
    const result = await refine(
      { itinerary: trip, instruction: 'running late', mode: 'replan_from_now', now },
      { deps },
    );
    const [first, second, ...rest] = result.itinerary.days[0]?.activities ?? [];
    for (const [after, title] of [
      [first, 'Pantheon'],
      [second, 'Osteria Corvo'],
    ] as const) {
      expect([after?.title, after?.time]).toEqual([title, stopNamed(trip, title).time]);
    }
    for (const a of rest) expect(a.time >= now.time).toBe(true);
    expect(result.itinerary.days[1]).toEqual(trip.days[1]);
  });

  it('adds nothing before now on the current day', async () => {
    const { deps } = editing([
      edit('add', null, { dayNumber: 1, startTime: '09:00', stop: stop('Piazza Navona') }),
    ]);
    const result = await refine(
      { itinerary: trip, instruction: 'add Navona', mode: 'replan_from_now', now },
      { deps },
    );
    expect(stopNamed(result.itinerary, 'Piazza Navona').time >= now.time).toBe(true);
  });

  const late = { date: MONDAY, time: '14:00' };

  it('shortens or drops what no longer fits in the time left', async () => {
    const long: Itinerary = {
      ...trip,
      days: trip.days.map((d) => ({
        ...d,
        activities: d.activities.map((a) =>
          a.title === 'Trevi Fountain' || a.title === 'Spanish Steps' ? { ...a, durationMinutes: 300 } : a,
        ),
      })),
    };
    const { deps } = editing([]);
    const result = await refine(
      { itinerary: long, instruction: 'we are late', mode: 'replan_from_now', now: late },
      { deps },
    );
    const left = (result.itinerary.days[0]?.activities ?? []).slice(2);
    expect(left.reduce((sum, a) => sum + a.durationMinutes, 0)).toBeLessThanOrEqual(8 * 60);
    expect(left.flatMap((a) => a.warnings ?? []).map((w) => w.code)).not.toContain('overlap');
    expect(result.changeSummary).toMatch(/Shortened|Left out/);
  });

  it('never moves or shortens a locked stop to make room', async () => {
    const itinerary = withFlags('Spanish Steps', { isLocked: true });
    const { deps } = editing([]);
    const result = await refine(
      { itinerary, instruction: 'we are late', mode: 'replan_from_now', now: late },
      { deps },
    );
    const before = stopNamed(itinerary, 'Spanish Steps');
    const after = stopNamed(result.itinerary, 'Spanish Steps');
    expect([after.time, after.durationMinutes]).toEqual([before.time, before.durationMinutes]);
  });

  it('still re-times the day when the model does not answer', async () => {
    const llm = scriptedModel({
      'planner.refine': () => {
        throw new LlmError('overloaded', 'busy');
      },
    });
    const result = await refine(
      { itinerary: trip, instruction: 'late', mode: 'replan_from_now', now: { date: MONDAY, time: '15:40' } },
      { deps: testDeps({ llm, places: fakePlaces(romePlaces()) }) },
    );
    expect(result.changeSummary).toContain('only re-timed');
    expect(stopNamed(result.itinerary, 'Spanish Steps').time >= '15:40').toBe(true);
  });

  it('reports a failing model when there is nothing it can do alone', async () => {
    const llm = scriptedModel({
      'planner.refine': () => {
        throw new LlmError('rate_limited', 'quota', { retryable: false });
      },
    });
    await expect(
      refine({ itinerary: trip, instruction: 'less' }, { deps: testDeps({ llm }) }),
    ).rejects.toMatchObject({ code: 'rate_limited', retryable: false });
  });

  it('leaves a whole past day alone', async () => {
    const { deps } = editing([edit('remove', idOf('Pantheon'))]);
    const result = await refine(
      { itinerary: trip, instruction: 'x', mode: 'replan_from_now', now: { date: TUESDAY, time: '09:00' } },
      { deps },
    );
    expect(result.itinerary.days[0]).toEqual(trip.days[0]);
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
        { itinerary: trip, instruction: 'x', mode: 'replan_from_now', now: { date: MONDAY, time: '09:00' } },
        { deps: testDeps({ llm, places }), signal: controller.signal },
      ),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(calls).toEqual(['planner.refine']);
    expect(places.log).toEqual([]);
  });
});
