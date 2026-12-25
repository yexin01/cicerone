import { describe, expect, it } from 'vitest';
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
  const result = repairDays(plan, r, legs);
  return {
    ...result,
    ids: result.days.map((d) => d.activities.map((a) => a.id)),
    issues: result.days.flatMap((d) => issuesOf(d, r)),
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
