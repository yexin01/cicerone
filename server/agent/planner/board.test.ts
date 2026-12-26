import { describe, expect, it } from 'vitest';
import { addDays } from '../../../shared/engine/index.ts';
import { ActivitySchema, type Activity, type DayPlan, type OpeningHours } from '../../../shared/schemas.ts';
import { createLegBook, issuesOf, repairDays, type Rules } from './board.ts';
import { LIMITS } from './limits.ts';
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

function repair(plan: DayPlan[], r: Rules) {
  const legs = createLegBook(
    testDeps(),
    { modes: ['walk'], preferences: {}, currency: 'EUR' },
    { limits: LIMITS, signal: live(), left: () => 1_000 },
  );
  const { days, notes } = repairDays(plan, r, legs);
  return {
    days,
    notes: [...notes.values()],
    ids: days.map((d) => d.activities.map((a) => a.id)),
    issues: days.flatMap((d) => issuesOf(d, r)),
  };
}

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
    expect(result.notes.join(' ')).toContain('gallery');
  });

  const full = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => at(id, `${9 + 2 * i}:00`.padStart(5, '0')));

  it('drops optional stops of an overloaded day, down to the pace', () => {
    const result = repair(days(full), rules());
    expect(result.ids[0]).toHaveLength(4);
    expect(result.notes.join(' ')).toContain('no room');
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
    const long = { durationMinutes: 270, verification: 'verified' } as const;
    const kiosk = at('kiosk', '09:00', { durationMinutes: 45 });
    const result = repair(
      days([kiosk, at('a', '10:00', long), at('b', '14:00', long), at('c', '18:00', long)]),
      rules(),
    );
    // without the kiosk, which nobody confirmed, the day would still be half an hour too long
    expect(result.ids).toEqual([['kiosk', 'a', 'b']]);
    expect(result.notes).toEqual(['Left out c: day 1 (Monday) has no room for it.']);
  });

  it('gives up optional stops only while that makes room for a must-see', () => {
    const optional = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => at(id, `${12 + i}:00`));
    const result = repair(
      days([at('palace', '09:00', { durationMinutes: 240 }), booked, ...optional]),
      rules({ palace: hours('09:00', '17:00') }, { keep: new Set(['palace']), maxStops: 9 }),
    );
    expect(result.issues).toEqual([]);
    expect(result.ids[0]).toContain('palace');
    expect(result.ids[0]).toHaveLength(6);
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

  describe('with a view meant for the evening', () => {
    const view = (time: string) =>
      at('view', time, { type: 'nature', durationMinutes: 60, tags: ['outdoor', 'evening'] });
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
      // both at eight: whichever comes second ends after ten
      const result = repair(
        days([at('museum', '09:00'), view('20:00'), dinner('20:00')]),
        evening({ view: 20 * 60, dinner: 20 * 60 }),
      );
      expect(result.issues).toEqual([]);
      expect(result.ids[0]).toHaveLength(3);
      expect(seen(result)?.time).toBe('10:30');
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
