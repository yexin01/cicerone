import { describe, expect, it } from 'vitest';
import { act, day, leg, option, random } from '../__fixtures__/builders.ts';
import type { Activity, DayPlan } from '../schemas.ts';
import {
  findFreeSlots,
  insertActivityAtBestSlot,
  isFixedActivity,
  retimeDay,
  slotOnDay,
} from './schedule.ts';
import { parseTime } from './time.ts';

const times = (plan: DayPlan) => plan.activities.map((a) => a.time);
const ids = (plan: DayPlan) => plan.activities.map((a) => a.id);
const codes = (warnings: Record<string, Array<{ code: string }>>, id: string) =>
  (warnings[id] ?? []).map((w) => w.code);

describe('retimeDay', () => {
  it('chains activities with travel time, rounded up', () => {
    const plan = day([
      act('a', '09:00', { leg: leg(option('walk', 12)) }),
      act('b', '15:00', { durationMinutes: 45 }),
      act('c', '08:59'),
    ]);
    // Default day start is the earliest time present (08:59).
    expect(times(retimeDay(plan).day)).toEqual(['08:59', '10:15', '11:15']);
    expect(times(retimeDay(plan, { dayStart: '09:00' }).day)).toEqual(['09:00', '10:15', '11:15']);
    expect(
      times(retimeDay(plan, { dayStart: '09:00', roundToMinutes: 15, defaultTravelMinutes: 0 }).day),
    ).toEqual(['09:00', '10:15', '11:00']);
  });

  it('uses the selected transport option', () => {
    const plan = day([
      act('a', '09:00', {
        leg: { options: [option('walk', 40), option('taxi', 10)], selectedOptionId: 'walk' },
      }),
      act('b', '00:00'),
    ]);
    expect(times(retimeDay(plan, { dayStart: '09:00' }).day)).toEqual(['09:00', '10:40']);
  });

  it('never moves locked or blocked activities and reports conflicts', () => {
    const plan = day([
      act('long', '09:00', { durationMinutes: 180 }),
      act('booked', '11:00', { isLocked: true }),
      act('rest', '18:00', { type: 'blocked' }),
    ]);
    const { day: result, warnings } = retimeDay(plan);
    expect(times(result)).toEqual(['09:00', '11:00', '18:00']);
    expect(codes(warnings, 'booked')).toEqual(['locked_conflict', 'overlap']);
    expect(warnings.booked?.[0]?.message).toContain('"long"');
    expect(warnings.booked?.[0]?.message).toContain('12:00');
    expect(warnings.rest).toBeUndefined();
  });

  it('warns when only the travel makes a fixed activity unreachable', () => {
    const plan = day([
      act('a', '09:00', { leg: leg(option('transit', 30)) }),
      act('b', '10:10', { isLocked: true }),
    ]);
    const { warnings } = retimeDay(plan);
    expect(warnings.b).toHaveLength(1);
    expect(warnings.b?.[0]).toMatchObject({ code: 'locked_conflict', severity: 'warn' });
    expect(warnings.b?.[0]?.message).toContain('30 min');
  });

  it('schedules after the latest end when an earlier stop overran a fixed one', () => {
    const plan = day([
      act('long', '09:00', { durationMinutes: 240 }),
      act('booked', '10:00', { isLocked: true }),
      act('next', '11:00'),
    ]);
    expect(retimeDay(plan).day.activities[2]?.time).toBe('13:15');
  });

  it('flags activities after the end of the day', () => {
    const plan = day([act('a', '20:00', { durationMinutes: 90 }), act('b', '21:00')]);
    const { warnings } = retimeDay(plan, { dayEnd: '22:00' });
    expect(codes(warnings, 'a')).toEqual([]);
    expect(codes(warnings, 'b')).toEqual(['outside_day_window']);
    expect(retimeDay(plan, { dayEnd: '00:00' }).warnings.b).toBeUndefined();
    expect(retimeDay(plan, { dayEnd: '01:00' }).warnings.b).toBeUndefined();
  });

  it('clamps at 23:59 and warns instead of wrapping past midnight', () => {
    const plan = day([act('a', '22:00', { durationMinutes: 180 }), act('b', '09:00'), act('c', '10:00')]);
    const { day: result, warnings } = retimeDay(plan, { dayStart: '22:00' });
    expect(times(result)).toEqual(['22:00', '23:59', '23:59']);
    expect(codes(warnings, 'a')).toEqual(['outside_day_window']);
    expect(codes(warnings, 'c')).toEqual(['outside_day_window']);
    expect(warnings.a?.[0]?.message).toContain('midnight');
  });

  it('allows an activity to end exactly at midnight', () => {
    expect(retimeDay(day([act('a', '23:00')])).warnings).toEqual({});
  });

  it('honours earliest-start floors and extra fixed ids', () => {
    const plan = day([act('a', '09:00'), act('b', '12:00'), act('c', '15:00')]);
    expect(times(retimeDay(plan, { notBefore: { b: '12:00' } }).day)).toEqual(['09:00', '12:00', '13:15']);
    expect(times(retimeDay(plan, { fixedIds: ['c'] }).day)).toEqual(['09:00', '10:15', '15:00']);
  });

  it('handles empty and single-activity days', () => {
    expect(retimeDay(day([]))).toEqual({ day: day([]), warnings: {} });
    const single = day([act('a', '14:00')]);
    expect(retimeDay(single).day).toBe(single);
    expect(times(retimeDay(single, { dayStart: '10:00' }).day)).toEqual(['10:00']);
  });

  it('returns the same objects when nothing changes and never mutates', () => {
    const plan = day([act('a', '09:00'), act('b', '12:00')]);
    const frozen = structuredClone(plan);
    const { day: result } = retimeDay(plan);
    expect(plan).toEqual(frozen);
    expect(result.activities[0]).toBe(plan.activities[0]);
    expect(result).not.toBe(plan);
    expect(retimeDay(result).day).toBe(result);
  });

  it('property: fixed activities never move, order is kept, output is deterministic and idempotent', () => {
    const next = random(42);
    for (let run = 0; run < 300; run++) {
      const activities = Array.from({ length: 1 + Math.floor(next() * 8) }, (_, i) =>
        act(
          `x${i}`,
          `${String(6 + Math.floor(next() * 14)).padStart(2, '0')}:${next() > 0.5 ? '30' : '00'}`,
          {
            durationMinutes: Math.floor(next() * 200),
            isLocked: next() > 0.8,
            type: next() > 0.85 ? 'blocked' : 'culture',
            ...(next() > 0.5 ? { leg: leg(option('walk', Math.floor(next() * 50))) } : {}),
          },
        ),
      );
      const plan = day(activities);
      const first = retimeDay(plan, { dayEnd: '22:00' });
      expect(ids(first.day)).toEqual(ids(plan));
      plan.activities.forEach((activity, i) => {
        if (isFixedActivity(activity)) expect(first.day.activities[i]?.time).toBe(activity.time);
      });
      expect(retimeDay(plan, { dayEnd: '22:00' })).toEqual(first);
      const again = retimeDay(first.day, { dayStart: first.day.activities[0]!.time, dayEnd: '22:00' });
      expect(times(again.day)).toEqual(times(first.day));
      // Flexible activities never overlap what came before them.
      let busy = 0;
      first.day.activities.forEach((activity) => {
        const start = parseTime(activity.time);
        if (!isFixedActivity(activity) && start < 1439) expect(start).toBeGreaterThanOrEqual(busy);
        busy = Math.max(busy, start + activity.durationMinutes);
      });
    }
  });
});

describe('day helpers', () => {
  it('finds free slots, leaving room for known travel', () => {
    const plan = day([act('a', '10:00', { leg: leg(option('walk', 20)) }), act('b', '14:00')]);
    expect(findFreeSlots(plan, { dayStart: '09:00', dayEnd: '18:00', minMinutes: 30 })).toEqual([
      { start: '09:00', end: '10:00', startMin: 540, endMin: 600, minutes: 60, beforeActivityId: 'a' },
      {
        start: '11:20',
        end: '14:00',
        startMin: 680,
        endMin: 840,
        minutes: 160,
        afterActivityId: 'a',
        beforeActivityId: 'b',
      },
      { start: '15:00', end: '18:00', startMin: 900, endMin: 1080, minutes: 180, afterActivityId: 'b' },
    ]);
    expect(findFreeSlots(day([]))).toEqual([
      { start: '09:00', end: '22:00', startMin: 540, endMin: 1320, minutes: 780 },
    ]);
    expect(findFreeSlots(plan, { dayStart: '10:00', dayEnd: '11:00' })).toEqual([]);
  });
});

describe('insertActivityAtBestSlot', () => {
  const withoutTime = (activity: Activity): Omit<Activity, 'time'> & { time?: string } => {
    const copy: Omit<Activity, 'time'> & { time?: string } = { ...activity };
    delete copy.time;
    return copy;
  };
  const at = (id: string, time: string, lat: number, extra: Partial<Activity> = {}) =>
    act(id, time, { coordinates: { lat, lng: 0 }, ...extra });

  it('puts a timed activity where its time belongs without pulling others earlier', () => {
    const plan = day([act('a', '09:00', { leg: leg(option('walk', 5)) }), act('b', '15:00')]);
    const result = insertActivityAtBestSlot(plan, act('new', '12:00'));
    expect(ids(result.day)).toEqual(['a', 'new', 'b']);
    expect(times(result.day)).toEqual(['09:00', '12:00', '15:00']);
    expect(result.index).toBe(1);
    expect(result.day.activities[0]?.leg).toBeUndefined();
  });

  it('pushes later stops when a timed activity needs the room', () => {
    const plan = day([act('a', '09:00'), act('b', '10:15')]);
    const result = insertActivityAtBestSlot(plan, act('new', '10:00', { durationMinutes: 60 }));
    expect(ids(result.day)).toEqual(['a', 'new', 'b']);
    expect(times(result.day)).toEqual(['09:00', '10:15', '11:30']);
  });

  it('lets a visit wait for blocked time that starts at the same minute', () => {
    const plan = day([act('a', '09:00'), act('b', '15:00'), act('c', '17:00')]);
    const call = act('call', '15:00', { type: 'blocked' });
    const result = insertActivityAtBestSlot(plan, call);
    expect(ids(result.day)).toEqual(['a', 'call', 'b', 'c']);
    expect(times(result.day)).toEqual(['09:00', '15:00', '16:15', '17:30']);
    expect(result.warnings).toEqual({});
    // Two fixed things at one time stay a clash the traveler has to settle.
    const booked = day([act('a', '09:00'), act('b', '15:00', { isLocked: true })]);
    expect(ids(insertActivityAtBestSlot(booked, call).day)).toEqual(['a', 'b', 'call']);
  });

  it('chooses the smallest detour for an untimed activity', () => {
    const plan = day([at('south', '09:00', 0), at('mid', '11:00', 0.02), at('north', '14:00', 0.04)]);
    const untimed = withoutTime(at('new', '00:00', 0.03));
    const result = insertActivityAtBestSlot(plan, untimed);
    expect(ids(result.day)).toEqual(['south', 'mid', 'new', 'north']);
    expect(result.day.activities[2]?.time).toBe('12:15');
    expect(result.day.activities[3]?.time).toBe('14:00');
  });

  it('does not squeeze something in front of a locked booking it would collide with', () => {
    const plan = day([at('a', '09:00', 0), at('booked', '10:15', 0.02, { isLocked: true })]);
    const untimed = withoutTime(at('new', '00:00', 0.01, { durationMinutes: 90 }));
    const result = insertActivityAtBestSlot(plan, untimed);
    expect(ids(result.day)).toEqual(['a', 'booked', 'new']);
    expect(result.warnings).toEqual({});
    expect(result.day.activities[1]?.time).toBe('10:15');
  });

  it('prefers a free gap when nothing is on the map', () => {
    const plan = day([act('a', '09:00'), act('b', '14:00')]);
    const untimed = withoutTime(act('new', '00:00'));
    const result = insertActivityAtBestSlot(plan, untimed);
    expect(ids(result.day)).toEqual(['a', 'new', 'b']);
    expect(times(result.day)).toEqual(['09:00', '10:15', '14:00']);
  });

  it('puts a sight behind dinner only when it cannot go before it', () => {
    const plan = (dinner: Partial<Activity> = {}) =>
      day([
        at('museum', '10:00', 0),
        at('lunch', '13:00', 0.01, { type: 'food' }),
        at('dinner', '19:30', 0.05, { type: 'food', ...dinner }),
      ]);
    const near = (extra: Partial<Activity> = {}) =>
      withoutTime(at('new', '00:00', 0.06, { type: 'culture', ...extra }));
    // It is right next to the restaurant, so by distance alone it would be opened at 20:45.
    expect(ids(insertActivityAtBestSlot(plan(), near()).day)).toEqual(['museum', 'lunch', 'new', 'dinner']);
    // A night out belongs there.
    expect(ids(insertActivityAtBestSlot(plan(), near({ type: 'nightlife' })).day)).toEqual([
      'museum',
      'lunch',
      'dinner',
      'new',
    ]);
    // A booked table does not move, and on this day nothing fits before it.
    const full = day([
      at('hike', '10:00', 0, { durationMinutes: 8 * 60 }),
      at('dinner', '18:30', 0.05, { type: 'food', isLocked: true }),
    ]);
    const last = insertActivityAtBestSlot(full, near());
    expect(ids(last.day)).toEqual(['hike', 'dinner', 'new']);
    expect(last.warnings).toEqual({});
  });

  it('does not count on a check-in to wait, however well a stop would lie ahead of it', () => {
    const plan = day([
      at('museum', '09:00', 0, { durationMinutes: 120 }),
      at('checkin', '11:15', 0.05, { type: 'logistics', durationMinutes: 30 }),
    ]);
    const result = insertActivityAtBestSlot(plan, withoutTime(at('new', '00:00', 0.025)));
    expect(ids(result.day)).toEqual(['museum', 'checkin', 'new']);
    expect(times(result.day)).toEqual(['09:00', '11:15', '12:00']);
    expect(result.warnings).toEqual({});
  });

  it('puts a sight where the fewest are seen after their usual hours, however near', () => {
    const plan = day([
      at('museum', '10:00', 0),
      at('park', '12:30', 0.05, { type: 'nature', durationMinutes: 5 * 60 }),
    ]);
    const near = (extra: Partial<Activity>) => withoutTime(at('new', '00:00', 0.06, extra));
    // Next to the park, so by distance alone it would be opened at half past five.
    expect(ids(insertActivityAtBestSlot(plan, near({ type: 'culture' })).day)).toEqual([
      'museum',
      'new',
      'park',
    ]);
    expect(ids(insertActivityAtBestSlot(plan, near({ type: 'culture', tags: ['outdoor'] })).day)).toEqual([
      'museum',
      'park',
      'new',
    ]);
  });

  it('uses the day before an evening that is already planned', () => {
    const plan = day([act('dinner', '19:30', { type: 'food', isLocked: true })]);
    const result = insertActivityAtBestSlot(plan, withoutTime(act('new', '00:00')));
    expect(ids(result.day)).toEqual(['new', 'dinner']);
    expect(times(result.day)).toEqual(['09:00', '19:30']);
    // Not when the traveler only gets there in the evening.
    const late = day([act('arrival', '18:30', { type: 'logistics' })]);
    expect(ids(insertActivityAtBestSlot(late, withoutTime(act('new', '00:00'))).day)).toEqual([
      'arrival',
      'new',
    ]);
  });

  it('ends the day with a night out, wherever the bar is', () => {
    const list = [
      at('museum', '10:00', 0),
      at('dinner', '19:30', 0.05, { type: 'food' }),
      at('club', '00:30', 0.05, { type: 'nightlife' }),
    ];
    const bar = withoutTime(at('new', '00:00', 0, { type: 'nightlife' }));
    expect(ids(insertActivityAtBestSlot(day(list.slice(0, 2)), bar).day)).toEqual([
      'museum',
      'dinner',
      'new',
    ]);
    expect(ids(insertActivityAtBestSlot(day(list), bar).day)).toEqual(['museum', 'dinner', 'new', 'club']);
  });

  it('fills an empty day', () => {
    const untimed = withoutTime(act('new', '00:00'));
    expect(times(insertActivityAtBestSlot(day([]), untimed).day)).toEqual(['09:00']);
    expect(times(insertActivityAtBestSlot(day([]), untimed, { dayStart: '10:30' }).day)).toEqual(['10:30']);
  });
});

describe('the place of a stop that comes from another day', () => {
  const list = [
    act('museum', '10:00'),
    act('lunch', '12:30', { type: 'food' }),
    act('park', '14:30'),
    act('dinner', '20:00', { type: 'food', durationMinutes: 90 }),
  ];
  const full = day(list);

  it('is not behind dinner for a sight, whatever the hour it had', () => {
    for (const time of ['09:00', '15:00', '21:30']) {
      expect(slotOnDay(full, act('gallery', time), '22:00')).toBeLessThan(4);
    }
  });

  it('is where the hour belongs for what has one', () => {
    expect(slotOnDay(full, act('lunch2', '13:00', { type: 'food' }))).toBe(2);
    expect(slotOnDay(full, act('bar', '22:30', { type: 'nightlife' }))).toBe(4);
    expect(slotOnDay(full, act('call', '15:45', { type: 'blocked' }))).toBe(3);
    expect(slotOnDay(full, act('sunset', '18:30', { type: 'nature', tags: ['evening'] }))).toBe(3);
    expect(slotOnDay(full, act('concert', '21:45', { tags: ['evening'] }))).toBe(4);
    expect(slotOnDay(full, act('tour', '09:00', { isLocked: true }))).toBe(0);
  });

  it('is ahead of the stops after midnight', () => {
    const night = day([...list, act('club', '00:30', { type: 'nightlife' })]);
    expect(slotOnDay(night, act('gallery', '15:00'))).toBeLessThan(5);
  });

  it('is the only one on an empty day', () => {
    expect(slotOnDay(day([]), act('gallery', '15:00'))).toBe(0);
  });
});

describe('stops after midnight', () => {
  const night = () => [
    act('museum', '10:00'),
    act('dinner', '20:00', { type: 'food' }),
    act('bar', '00:30', { type: 'nightlife' }),
  ];

  it('does not start the whole day at the hour of a late-night stop', () => {
    expect(retimeDay(day(night())).day.activities[0]?.time).toBe('10:00');
    const held = retimeDay(day(night()), { notBefore: { dinner: '20:00', bar: '00:30' } });
    expect(times(held.day)).toEqual(['10:00', '20:00', '00:30']);
  });

  it('reads a booked late-night stop as following the evening, not overlapping it', () => {
    const [museum, dinner, bar] = night();
    const { warnings } = retimeDay(day([museum!, dinner!, { ...bar!, isLocked: true }]));
    expect(codes(warnings, 'bar')).toEqual(['outside_day_window']);
  });

  it('keeps a late stop that a long evening pushes back in the small hours, stably', () => {
    const plan = day([
      act('dinner', '23:00', { type: 'food', durationMinutes: 120 }),
      act('bar', '00:30', { type: 'nightlife' }),
    ]);
    const once = retimeDay(plan, { notBefore: { bar: '00:30' } }).day;
    expect(times(once)).toEqual(['23:00', '01:15']);
    expect(retimeDay(once).day).toBe(once);
  });

  it('chooses a slot for an untimed stop the same way with or without a late bar', () => {
    const item = { ...act('x', '00:00'), time: undefined };
    for (const list of [night().slice(0, 2), night()]) {
      expect(ids(insertActivityAtBestSlot(day(list), item).day).slice(0, 3)).toEqual([
        'museum',
        'x',
        'dinner',
      ]);
    }
  });

  it('stays stable when a small-hours stop sits out of order', () => {
    const lists = [
      [act('a', '21:30', { durationMinutes: 96 }), act('b', '01:30', { type: 'blocked' }), act('c', '09:00')],
      [act('a', '22:30'), act('b', '07:07'), act('c', '18:07'), act('d', '02:07', { isLocked: true })],
    ];
    for (const list of lists) {
      const once = retimeDay(day(list)).day;
      expect(times(retimeDay(once).day)).toEqual(times(once));
      // The misplaced stop does not pull the day into the night.
      expect(times(once).filter((time) => time < '05:00')).toHaveLength(1);
    }
  });

  it('settles when closing gaps changes how a trailing small-hours stop reads', () => {
    const once = retimeDay(
      day([
        act('a', '07:30'),
        act('b', '18:55', { durationMinutes: 20 }),
        act('c', '01:30', { type: 'blocked', durationMinutes: 300 }),
        act('d', '04:00', { type: 'leisure' }),
      ]),
    ).day;
    expect(retimeDay(once).day).toBe(once);
  });

  it('inserts past-midnight stops at the end of the day', () => {
    const added = insertActivityAtBestSlot(
      day(night().slice(0, 2)),
      act('bar', '00:30', { type: 'nightlife' }),
    );
    expect(ids(added.day)).toEqual(['museum', 'dinner', 'bar']);
    expect(times(added.day)).toEqual(['10:00', '20:00', '00:30']);
  });
});
