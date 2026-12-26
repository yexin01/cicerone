import { describe, expect, it } from 'vitest';
import { addDays, parseTime } from '../../../shared/engine/index.ts';
import { ActivitySchema, type Activity, type DayPlan, type OpeningHours } from '../../../shared/schemas.ts';
import { createLegBook, issuesOf, orderDay, repairDays, repairNotes, type Rules } from './board.ts';
import { LIMITS } from './limits.ts';
import type { Slot } from './schedule.ts';
import { departureTimes } from './travel.ts';
import { hours, live, near, testDeps } from './testkit.ts';

/** A Monday and the day after. */
const DATES = ['2027-03-29', '2027-03-30'];

const at = (id: string, time: string, extra: Partial<Activity> = {}): Activity =>
  ActivitySchema.parse({
    id,
    time,
    title: id,
    description: '',
    location: 'Rome',
    type: 'culture',
    durationMinutes: 90,
    coordinates: near(0),
    place: { provider: 'mock', id, name: id },
    ...extra,
  });

/** Nobody could say where this is. */
const lost = (id: string, time: string, extra: Partial<Activity> = {}) =>
  at(id, time, { coordinates: undefined, place: undefined, verification: 'unverified', ...extra });

const days = (...lists: Activity[][]): DayPlan[] =>
  lists.map((activities, i) => ({ date: DATES[i] as string, dayNumber: i + 1, activities }));

function rules(opening: Record<string, OpeningHours> = {}, extra: Partial<Rules> = {}): Rules {
  return {
    windowFor: () => ({ start: 9 * 60, end: 22 * 60 }),
    hours: (a) => opening[a.id],
    slots: new Map(),
    holds: new Map(),
    buffer: 0,
    maxStops: 4,
    frozen: new Set(),
    keep: new Set(),
    ...extra,
  };
}

const legBook = () =>
  createLegBook(
    testDeps(),
    { modes: ['walk'], preferences: {}, currency: 'EUR' },
    { limits: LIMITS, signal: live(), left: () => 1_000 },
  );

function repair(plan: DayPlan[], r: Rules, drafted = plan) {
  const days = repairDays(plan, r, legBook(), drafted);
  return {
    days,
    notes: [...repairNotes(drafted, days, r).values()],
    ids: days.map((d) => d.activities.map((a) => a.id)),
    issues: days.flatMap((d) => issuesOf(d, r)),
  };
}

/** Rules for a day with these meals, each held for its hour like the ones a plan is drafted with. */
const meals = (
  opening: Record<string, OpeningHours>,
  held: Record<string, [Slot, string]>,
  evening?: number,
) =>
  rules(opening, {
    windowFor: () => ({ start: 9 * 60, end: 22 * 60, evening }),
    slots: new Map(Object.entries(held).map(([id, [slot]]) => [id, slot])),
    holds: new Map(Object.entries(held).map(([id, [, time]]) => [id, parseTime(time)])),
  });

const timesOf = (day: DayPlan | undefined) => day?.activities.map((a) => `${a.time} ${a.id}`);

const MONDAYS_SHUT = hours('09:00', '22:00', [1]);

describe('repairDays', () => {
  it('moves a stop to a time of day when it is open', () => {
    const result = repair(
      days([at('museum', '09:00'), at('square', '11:00'), at('garden', '13:00')]),
      rules({ museum: hours('14:00', '20:00') }),
    );
    expect(result.issues).toEqual([]);
    expect(result.ids[0]?.[0]).not.toBe('museum');
  });

  it('moves or swaps a stop to the day it is open, and says so', () => {
    const result = repair(
      days([at('gallery', '09:00'), at('square', '11:00')], [at('forum', '09:00'), at('garden', '11:00')]),
      rules({ gallery: MONDAYS_SHUT }),
    );
    expect(result.issues).toEqual([]);
    expect(result.ids[1]).toContain('gallery');
    expect(result.notes).toContain(
      'Moved gallery to Tuesday (day 2) because of its opening hours on Monday.',
    );
  });

  it('gives opening hours as the reason only for a stop that was closed all day', () => {
    const result = repair(
      days([at('museum', '09:00'), at('gallery', '11:00')], [at('garden', '12:00')]),
      rules({ museum: hours('09:00', '11:00'), gallery: hours('09:00', '11:00') }),
    );
    expect(result.issues).toEqual([]);
    expect(result.notes).toEqual([
      expect.stringMatching(/^Moved .* to Tuesday \(day 2\) so that both days work\.$/),
    ]);
  });

  const lasting = (id: string, time: string, durationMinutes: number) => at(id, time, { durationMinutes });

  it('puts a day together anew when no single change mends it', () => {
    const result = repair(
      days([lasting('museum', '09:00', 180), lasting('palace', '12:00', 180), lasting('walk', '15:00', 60)]),
      rules({ museum: hours('13:00', '19:00'), palace: hours('13:00', '19:00') }),
    );
    expect(result.issues).toEqual([]);
    expect(timesOf(result.days[0])).toEqual(['09:00 walk', '13:00 palace', '16:00 museum']);
  });

  it('does not settle for a visit that the doors close on', () => {
    const [morning, noon] = [hours('10:00', '17:00'), hours('13:00', '19:00')];
    const result = repair(
      days([
        lasting('museum', '09:00', 180),
        lasting('church', '12:00', 60),
        lasting('square', '13:00', 60),
        lasting('palace', '14:00', 180),
      ]),
      rules({ museum: noon, church: morning, square: noon, palace: morning }),
    );
    expect(result.issues).toEqual([]);
    expect(result.days[0]?.activities.map((a) => a.durationMinutes)).toEqual([60, 180, 60, 180]);
  });

  it.each([
    ['the other city', ['Rome', 'Florence'], [4, 1]],
    ['the same city', ['Rome', 'Rome'], [4, 2]],
  ])('moves nothing it cannot place to a day in %s, or else it does', (_name, cities, stops) => {
    const full = ['a', 'b', 'c', 'd', 'e'].map((id, i) => lost(id, `${9 + 2 * i}:00`.padStart(5, '0')));
    const plan = days(full, [lost('garden', '09:00')]).map((day, i) => ({ ...day, city: cities[i] }));
    const result = repair(plan, rules());
    expect(result.issues).toEqual([]);
    expect(result.ids.map((ids) => ids.length)).toEqual(stops);
  });

  it('leaves nothing out while another day has room for it', () => {
    const morning = hours('09:00', '13:00');
    const result = repair(
      days(
        [
          lasting('gallery', '09:00', 90),
          lasting('walk', '10:30', 60),
          lasting('market', '11:30', 120),
          lasting('palace', '13:30', 180),
        ],
        [lasting('view', '09:00', 90)],
      ),
      rules(
        { gallery: hours('14:00', '20:00'), market: morning, palace: morning, view: hours('17:00', '22:00') },
        { maxStops: 3 },
      ),
    );
    expect(result.issues).toEqual([]);
    expect(result.ids.flat()).toHaveLength(5);
    expect(result.notes.join(' ')).not.toContain('Left out');
  });

  const full = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => at(id, `${9 + 2 * i}:00`.padStart(5, '0')));

  it('drops optional stops of an overloaded day, down to the pace', () => {
    const result = repair(days(full), rules());
    expect(result.ids[0]).toHaveLength(4);
    expect(result.notes).toEqual([
      'Left out e to keep day 1 (Monday) to 4 stops.',
      'Left out f to keep day 1 (Monday) to 4 stops.',
    ]);
  });

  it('keeps what has to be booked ahead, and gives up a lesser stop for it', () => {
    const palace = at('palace', '09:00', { bookingRequired: true, durationMinutes: 300 });
    const others = ['a', 'b', 'c', 'd', 'e'].map((id, i) => lasting(id, `${14 + i}:00`, 125));
    const result = repair(days([palace, ...others]), rules({}, { maxStops: 5 }));
    expect(result.issues).toEqual([]);
    // the day would be on time without the palace alone, and without two of the others
    expect(result.ids[0]?.toSorted()).toEqual(['a', 'b', 'c', 'd', 'palace']);
  });

  it('never drops a must-see, a locked stop or what has already happened', () => {
    const protectedDay = full.map((a) => (a.id === 'f' ? { ...a, isLocked: true } : a));
    const result = repair(days(protectedDay), rules({}, { keep: new Set(['e']), frozen: new Set(['d']) }));
    expect(result.ids[0]).toEqual(expect.arrayContaining(['d', 'e', 'f']));
    expect(result.days[0]?.activities.find((a) => a.id === 'f')?.time).toBe('19:00');
    expect(result.days[0]?.activities.find((a) => a.id === 'd')?.time).toBe('15:00');
  });

  it('leaves a stop that is never open in the plan when it must be seen', () => {
    const never: OpeningHours = { periods: [] };
    const result = repair(days([at('shut', '09:00')]), rules({ shut: never }, { keep: new Set(['shut']) }));
    expect(result.ids[0]).toEqual(['shut']);
    expect(result.issues.map((i) => i.kind)).toEqual(['closed']);
  });

  it('schedules around a locked stop in the middle of the day', () => {
    const result = repair(
      days([
        at('a', '09:00', { durationMinutes: 180 }),
        at('lock', '10:00', { isLocked: true }),
        at('b', '11:00'),
      ]),
      rules(),
    );
    expect(result.issues).toEqual([]);
    expect(result.days[0]?.activities.find((a) => a.id === 'lock')?.time).toBe('10:00');
  });

  const booked = at('booked', '10:00', { isLocked: true });

  it('gives up as few stops as it takes', () => {
    const long = { durationMinutes: 360, verification: 'verified' } as const;
    const kiosk = at('kiosk', '09:00', { durationMinutes: 45 });
    const result = repair(
      days([kiosk, at('a', '10:00', long), at('b', '14:00', long), at('c', '18:00', long)]),
      rules(),
    );
    // without the kiosk, which nobody confirmed, the day would still be too long
    expect(result.ids).toEqual([['kiosk', 'a', 'b']]);
    expect(result.notes).toEqual(['Left out c: day 1 (Monday) has no room for it.']);
  });

  it('has every visit a little shorter rather than leaving one out', () => {
    const long = { durationMinutes: 270 };
    const result = repair(
      days([at('a', '09:00', long), at('b', '13:30', long), at('c', '18:00', long)]),
      rules(),
    );
    expect(result.issues).toEqual([]);
    expect(result.ids).toEqual([['a', 'b', 'c']]);
    expect(result.days[0]?.activities.every((a) => a.durationMinutes >= 270 * 0.75)).toBe(true);
    expect(result.notes).toEqual(['Shortened visits on day 1 to fit them in.']);
  });

  it('gives up optional stops only while that makes room for a must-see', () => {
    const optional = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => at(id, `${12 + i}:00`));
    const result = repair(
      days([at('palace', '09:00', { durationMinutes: 240 }), booked, ...optional]),
      rules({ palace: hours('09:00', '17:00') }, { keep: new Set(['palace']), maxStops: 9 }),
    );
    expect(result.issues).toEqual([]);
    expect(result.ids[0]).toContain('palace');
    expect(result.ids[0]).toHaveLength(7);
  });

  it('shortens only the visits that are in the way', () => {
    const result = repair(
      days([at('palace', '09:00', { durationMinutes: 120 }), booked, at('forum', '12:00')]),
      rules({ palace: hours('09:00', '11:00') }, { keep: new Set(['palace', 'forum']) }),
    );
    expect(result.issues).toEqual([]);
    expect(result.days[0]?.activities.map((a) => [a.id, a.durationMinutes])).toEqual([
      ['palace', 60],
      ['booked', 90],
      ['forum', 90],
    ]);
  });

  it('keeps every stop of a day that would be as late without them', () => {
    const inTheWay = at('dinner', '10:00', { type: 'food' });
    const result = repair(
      days([inTheWay, booked, at('forum', '12:00'), at('garden', '14:00')]),
      rules({ dinner: hours('09:00', '11:00') }, { keep: new Set(['dinner']) }),
    );
    expect(result.ids[0]).toHaveLength(4);
    expect(result.notes).toEqual(['Day 1 holds more than fits into it: another day would help.']);
  });

  it('keeps a dinner at nine, the custom of the place, and lets it end after the day does', () => {
    const dinner = at('dinner', '21:00', { type: 'food' });
    const usual = meals({}, { dinner: ['dinner', '21:00'] }, 23 * 60);
    const result = repair(days([at('museum', '09:00'), dinner]), usual);
    expect(result.issues).toEqual([]);
    expect(timesOf(result.days[0])).toEqual(['09:00 museum', '21:00 dinner']);
  });

  it('has dinner earlier where the day ends at ten because the traveler said so', () => {
    const dinner = at('dinner', '21:00', { type: 'food' });
    const result = repair(days([dinner]), meals({}, { dinner: ['dinner', '21:00'] }));
    expect(result.issues).toEqual([]);
    expect(timesOf(result.days[0])).toEqual(['20:30 dinner']);
  });

  it('has dinner earlier where the kitchen closes', () => {
    const dinner = at('dinner', '21:00', { type: 'food' });
    const result = repair(
      days([dinner]),
      meals({ dinner: hours('18:00', '22:00') }, { dinner: ['dinner', '21:00'] }, 23 * 60),
    );
    expect(result.issues).toEqual([]);
    expect(timesOf(result.days[0])).toEqual(['20:30 dinner']);
  });

  it('has dinner rather than one more sight, also when an earlier repair left it out', () => {
    const sights = ['a', 'b', 'c', 'd'].map((id, i) => lasting(id, `${9 + 3 * i}:00`.padStart(5, '0'), 180));
    const dinner = at('dinner', '20:00', { type: 'food' });
    const held = meals({}, { dinner: ['dinner', '20:00'] });
    const result = repair(days(sights), held, days([...sights, dinner]));
    expect(result.issues).toEqual([]);
    expect(result.ids[0]).toHaveLength(4);
    expect(result.ids[0]).toContain('dinner');
  });

  it('puts the day together anew when that is what makes room for lunch', () => {
    const lunch = at('lunch', '13:30', { type: 'food', durationMinutes: 75 });
    const sights = [
      lasting('garden', '10:00', 45),
      lasting('fountain', '10:45', 30),
      lasting('church', '11:15', 45),
      lasting('arena', '12:00', 180),
    ];
    const short = rules(
      { lunch: hours('12:30', '15:00') },
      {
        windowFor: () => ({ start: 10 * 60, end: 17 * 60 }),
        slots: new Map([['lunch', 'lunch']]),
        holds: new Map([['lunch', parseTime('13:30')]]),
      },
    );
    const result = repair(days(sights), short, days([...sights, lunch]));
    expect(result.issues).toEqual([]);
    expect(timesOf(result.days[0])?.slice(0, 3)).toEqual(['10:00 church', '10:45 arena', '13:45 lunch']);
    expect(result.ids[0]).toHaveLength(4);
  });

  it('never has lunch in the evening', () => {
    const lunch = at('lunch', '13:00', { type: 'food', durationMinutes: 75 });
    const dinner = at('dinner', '20:00', { type: 'food' });
    const museum = at('museum', '10:00', { durationMinutes: 300 });
    const tour = at('tour', '15:00', { durationMinutes: 210 });
    const result = repair(
      days([museum, lunch, tour, dinner]),
      meals(
        { museum: hours('10:00', '16:00'), tour: hours('13:00', '19:00') },
        { lunch: ['lunch', '13:00'], dinner: ['dinner', '20:00'] },
      ),
    );
    expect(result.issues).toEqual([]);
    // the tour ends when the doors close, which leaves most of it
    expect(timesOf(result.days[0])).toEqual(['10:00 museum', '15:00 lunch', '16:15 tour', '20:00 dinner']);
    expect(result.days[0]?.activities[2]?.durationMinutes).toBe(165);
    expect(result.notes).toEqual(['Shortened visits on day 1 to fit them in.']);
  });

  describe('with a view meant for the evening', () => {
    const view = (time: string, durationMinutes = 60) =>
      at('view', time, { type: 'nature', durationMinutes, tags: ['outdoor', 'evening'] });
    const dinner = (time: string) => at('dinner', time, { type: 'food' });
    const evening = (holds: { view: number; dinner: number }, opening: Record<string, OpeningHours> = {}) =>
      rules(opening, {
        slots: new Map([
          ['view', 'evening'],
          ['dinner', 'dinner'],
        ]),
        holds: new Map(Object.entries(holds)),
      });
    const seen = (result: ReturnType<typeof repair>) =>
      result.days[0]?.activities.find((a) => a.id === 'view');

    it('keeps its hour while the evening has room for it', () => {
      const result = repair(
        days([at('museum', '09:00'), view('18:00'), dinner('19:30')]),
        evening({ view: 18 * 60, dinner: 19 * 60 }, { museum: MONDAYS_SHUT }),
      );
      expect(result.issues.map((i) => i.kind)).toEqual(['closed']);
      expect(seen(result)).toMatchObject({ time: '18:00', tags: ['outdoor', 'evening'] });
    });

    it('has it seen by day rather than not at all', () => {
      // both at eight: whichever comes second ends long after ten
      const result = repair(
        days([at('museum', '09:00'), view('20:00', 120), dinner('20:00')]),
        evening({ view: 20 * 60, dinner: 20 * 60 }),
      );
      expect(result.issues).toEqual([]);
      expect(result.ids[0]).toHaveLength(3);
      // before or after the museum
      expect(['09:00', '10:30']).toContain(seen(result)?.time);
      expect(seen(result)?.tags).toEqual(['outdoor']);
    });
  });

  it('stays quick for a month in which every day is overfull', { timeout: 30_000 }, () => {
    const month = Array.from({ length: 30 }, (_, d): DayPlan => ({
      date: addDays('2027-03-29', d),
      dayNumber: d + 1,
      activities: Array.from({ length: 9 }, (_, i) =>
        at(`d${d}s${i}`, `${String(9 + i).padStart(2, '0')}:00`, { coordinates: near((d + i) / 900) }),
      ),
    }));
    const opening = Object.fromEntries(
      month.flatMap((day) => day.activities.map((a, i) => [a.id, hours('10:00', '16:00', [i % 7])])),
    );
    const result = repair(month, rules(opening));
    expect(result.days.every((day) => day.activities.length <= 4)).toBe(true);
  });
});

describe('sights of which nobody knows the hours', () => {
  const inside = (id: string, time: string, durationMinutes: number, extra: Partial<Activity> = {}) =>
    at(id, time, { tags: ['indoor'], durationMinutes, ...extra });

  const endOf = (day: DayPlan | undefined, id: string) => {
    const stop = day?.activities.find((a) => a.id === id);
    return stop ? parseTime(stop.time) + stop.durationMinutes : NaN;
  };

  it('are seen by day when they were planned for the time after such sights close', () => {
    const held = {
      ...meals(
        { cathedral: hours('10:15', '15:45'), gallery: hours('08:15', '18:30') },
        { lunch: ['lunch', '14:00'], dinner: ['dinner', '20:00'] },
      ),
      maxStops: 6,
    };
    const plan = days([
      inside('cathedral', '10:15', 90),
      at('square', '12:10', { tags: ['outdoor'], durationMinutes: 30, coordinates: near(0.002) }),
      at('lunch', '14:00', { type: 'food', durationMinutes: 75, coordinates: near(0.004) }),
      inside('gallery', '15:40', 150, { coordinates: near(0.003) }),
      inside('basilica', '18:40', 75, { coordinates: near(0.005) }),
      at('dinner', '20:15', { type: 'food' }),
    ]);
    const { days: result, issues } = repair(plan, held);
    expect(issues).toEqual([]);
    expect(result[0]?.activities).toHaveLength(6);
    expect(endOf(result[0], 'basilica')).toBeLessThanOrEqual(18 * 60);
  });

  it('trade places with what another day has out in the open', () => {
    const full = (id: string) => inside(id, '09:00', 420, { isMandatory: true });
    const garden = at('garden', '16:00', { tags: ['outdoor'], type: 'nature' });
    const plan = days(
      [full('palace'), garden, inside('crypt', '17:30', 90)],
      [full('castle'), at('park', '16:00', { type: 'nature' }), at('hill', '17:30', { type: 'nature' })],
    );
    const { days: result, ids } = repair(plan, rules());
    expect(ids.map((day) => day.length)).toEqual([3, 3]);
    const day = result.find((d) => d.activities.some((a) => a.id === 'crypt'));
    expect(endOf(day, 'crypt')).toBeLessThanOrEqual(18 * 60);
  });

  it('come late rather than what the trip is for', () => {
    const lesser = ['a', 'b', 'c'].map((id, i) => inside(id, `${9 + 2 * i}:00`.padStart(5, '0'), 150));
    const palace = inside('palace', '16:30', 150, { bookingRequired: true });
    const { ids } = repair(days([...lesser, palace]), rules());
    expect(ids[0]).toHaveLength(4);
    expect(ids[0]?.at(-1)).not.toBe('palace');
  });

  it.each([
    ['is out in the open', { tags: ['outdoor'] }, undefined],
    ['is meant for the evening', { tags: ['indoor', 'evening'] }, undefined],
    ['is known to be open', {}, hours('09:00', '22:00')],
    ['has been booked', { isLocked: true }, undefined],
    ['loses little', { durationMinutes: 40 }, undefined],
  ])('are the only ones: what %s stays where it is', (_what, extra, opening) => {
    const last = inside('last', '17:30', 120, extra);
    const plan = days([at('park', '09:00', { type: 'nature', durationMinutes: 510 }), last]);
    const { ids } = repair(plan, rules(opening ? { last: opening } : {}));
    expect(ids).toEqual([['park', 'last']]);
  });

  it('do not take the place of what would find closed doors for it', () => {
    const plan = days([inside('museum', '09:00', 510), inside('church', '17:30', 90)]);
    const { ids, issues } = repair(plan, rules({ museum: hours('09:00', '17:30') }));
    expect(ids).toEqual([['museum', 'church']]);
    expect(issues).toEqual([]);
  });

  it('are not put last for a shorter way to the dinner', () => {
    const [plan] = days([
      inside('church', '09:00', 60, { coordinates: near(0.02) }),
      at('park', '10:30', { type: 'nature', durationMinutes: 420, coordinates: near(0) }),
      at('garden', '18:00', { type: 'nature', durationMinutes: 60, coordinates: near(0.01) }),
      at('dinner', '20:30', { type: 'food', isLocked: true, coordinates: near(0.03) }),
    ]);
    const ordered = (r: Rules) => orderDay(plan!, r, legBook()).activities.map((a) => a.id);
    expect(ordered(rules())).toEqual(['church', 'park', 'garden', 'dinner']);
    const open = rules({ church: hours('09:00', '22:00') });
    expect(ordered(open)).toEqual(['park', 'garden', 'church', 'dinner']);
  });
});

describe('departureTimes', () => {
  const evening = [
    at('dinner', '20:00', { type: 'food' }),
    at('bar', '23:00', { type: 'nightlife', durationMinutes: 75 }),
    at('late', '00:30', { type: 'nightlife', durationMinutes: 60 }),
    at('later', '01:45', { type: 'nightlife' }),
  ];

  it('leaves when the stop before ends, on the destination clock, past midnight on the next date', () => {
    // Rome is UTC+2 on this date, after the clocks go forward
    expect(departureTimes(evening, '2027-03-29', 'Europe/Rome')).toEqual([
      '2027-03-29T19:30:00.000Z',
      '2027-03-29T22:15:00.000Z',
      '2027-03-29T23:30:00.000Z',
    ]);
  });

  it('says nothing when the time zone is unknown', () => {
    expect(departureTimes(evening, '2027-03-29', undefined)).toEqual([undefined, undefined, undefined]);
  });
});
