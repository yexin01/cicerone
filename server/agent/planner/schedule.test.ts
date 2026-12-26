import { describe, expect, it } from 'vitest';
import {
  ActivitySchema,
  type Activity,
  type OpeningHours,
  type TravelPreferences,
} from '../../../shared/schemas.ts';
import { dayWindow, travelDayWindow, windowPreferences } from './context.ts';
import {
  dayIssues,
  fileStop,
  ISSUE_WEIGHTS,
  scheduleDay,
  type ScheduleOptions,
  type Slot,
} from './schedule.ts';
import { hours, MONDAY } from './testkit.ts';

const at = (id: string, time: string, extra: Partial<Activity> = {}): Activity =>
  ActivitySchema.parse({
    id,
    time,
    title: id,
    description: '',
    location: 'Rome',
    type: 'culture',
    durationMinutes: 90,
    ...extra,
  });

function schedule(
  activities: Activity[],
  opening: Record<string, OpeningHours>,
  extra: Partial<ScheduleOptions> = {},
) {
  const options = { window: dayWindow({}), hours: (a: Activity) => opening[a.id], buffer: 0, ...extra };
  const day = scheduleDay({ date: MONDAY, dayNumber: 1, activities }, options);
  return { times: day.activities.map((a) => a.time), issues: dayIssues(day, options).map((i) => i.kind) };
}

describe('dayWindow', () => {
  it('reads an end in the small hours as the next morning', () => {
    const window = dayWindow({ dayStart: '10:00', dayEnd: '01:30' });
    expect(window).toEqual({ start: 600, end: 1530 });
    expect(windowPreferences(window)).toEqual({ dayStart: '10:00', dayEnd: '01:30' });
    expect(dayWindow({ dayStart: '10:00', dayEnd: '00:00' }).end).toBe(1440);
  });

  it('does not take an end before the start for one on the next day', () => {
    expect(dayWindow({ dayStart: '10:00', dayEnd: '08:00' }).end).toBe(1440);
  });

  it('has dinner end after the day does, unless the traveler said when it ends', () => {
    const dinner = at('dinner', '21:00', { type: 'food' });
    const museum = at('museum', '21:00');
    const holds = new Map([
      ['dinner', 21 * 60],
      ['museum', 21 * 60],
    ]);
    const issues = (stop: Activity, preferences: TravelPreferences) =>
      schedule([stop], {}, { window: dayWindow(preferences), holds }).issues;
    expect(issues(dinner, {})).toEqual([]);
    expect(issues(museum, {})).toEqual(['late']);
    expect(issues(dinner, { dayEnd: '22:00' })).toEqual(['late']);
    expect(issues(dinner, { avoid: ['late_nights'] })).toEqual(['late']);
  });

  it('leaves no time on a day of a late arrival or a night departure', () => {
    const transfer = (time: string) => ({ type: 'flight' as const, location: '', time });
    const logistics = {
      arrival: transfer('22:00'),
      departure: transfer('02:00'),
      accommodation: { name: '', address: '' },
    };
    const base = dayWindow({});
    const first = travelDayWindow(base, logistics, 1, [1, 2, 3]);
    const last = travelDayWindow(base, logistics, 3, [1, 2, 3]);
    expect(first.start).toBeGreaterThanOrEqual(first.end);
    expect(last.start).toBeGreaterThanOrEqual(last.end);
    // the way to the airport starts at eleven the evening before
    const evening = travelDayWindow({ start: 9 * 60, end: 24 * 60 }, logistics, 2, [1, 2, 3]);
    expect(evening).toEqual({ start: 9 * 60, end: 23 * 60, cutoff: 23 * 60 });
  });
});

describe('fileStop', () => {
  const filed = (stop: Activity) => {
    const plan = { slots: new Map<string, Slot>(), holds: new Map<string, number>() };
    fileStop(stop, plan);
    return [plan.slots.get(stop.id), plan.holds.get(stop.id)];
  };

  it('holds a view at sunset and a bar past midnight for their part of the day, and no tour', () => {
    expect(filed(at('tour', '15:30'))).toEqual(['any', undefined]);
    expect(filed(at('view', '18:45', { type: 'nature', tags: ['outdoor', 'evening'] }))).toEqual([
      'evening',
      1125,
    ]);
    expect(filed(at('bar', '00:30', { type: 'nightlife' }))).toEqual(['night', 23 * 60]);
  });
});

describe('scheduleDay', () => {
  it('starts nothing before the day does, whatever early thing is fixed', () => {
    const early = at('run', '06:30', { isLocked: true, durationMinutes: 45 });
    expect(schedule([early, at('museum', '10:00')], {})).toEqual({ times: ['06:30', '09:00'], issues: [] });
  });

  it('counts a stop listed before a fixed one that comes earlier as in its way', () => {
    const early = at('tour', '09:00', { isLocked: true });
    const window = { start: 16 * 60, end: 22 * 60 };
    expect(schedule([at('museum', '16:00'), early], {}, { window }).issues).toEqual(['overlap']);
    expect(schedule([early, at('museum', '16:00')], {}, { window }).issues).toEqual([]);
  });

  it('waits for a bar that opens after the usual end of the day', () => {
    const bar = at('bar', '21:00', { type: 'nightlife' });
    const holds = new Map([['bar', 21 * 60]]);
    const result = schedule([bar], { bar: hours('22:00', '23:59') }, { holds });
    expect(result).toEqual({ times: ['22:00'], issues: [] });
  });

  it('waits any time for what opens late in the day, but lets nothing else wait with it', () => {
    const museum = at('museum', '09:00');
    const market = at('market', '18:30', { type: 'shopping' });
    const dinner = at('dinner', '20:00', { type: 'food' });
    const holds = new Map([['dinner', 20 * 60]]);
    const late = { market: hours('18:00', '23:00') };
    expect(schedule([museum, market], late)).toEqual({ times: ['09:00', '18:00'], issues: [] });
    expect(schedule([museum, market, dinner], late, { holds })).toEqual({
      times: ['09:00', '18:00', '20:00'],
      issues: [],
    });
    expect(schedule([market, museum], late)).toEqual({ times: ['09:00', '10:45'], issues: ['closed'] });
  });

  it('does not wait for a place that opens too late to see it', () => {
    const market = at('market', '18:30', { type: 'shopping' });
    const result = schedule([at('museum', '09:00'), market], { market: hours('21:30', '23:59') });
    expect(result).toEqual({ times: ['09:00', '10:45'], issues: ['closed'] });
  });
});

describe('dayIssues', () => {
  const weight = (stop: Activity, slot: Slot, opening?: OpeningHours, dayEnd?: string) =>
    dayIssues(
      { date: MONDAY, dayNumber: 1, activities: [stop] },
      { window: dayWindow({ dayEnd }), hours: () => opening, slot: () => slot },
    ).reduce((sum, i) => sum + i.weight, 0);

  it('counts a visit that is hardly begun when the doors close like one that finds them closed', () => {
    const until = (time: string) => weight(at('museum', '15:00'), 'any', hours('09:00', time));
    expect(until('16:30')).toBe(0);
    expect(until('16:25')).toBeLessThan(ISSUE_WEIGHTS.closed / 2);
    expect(until('15:05')).toBeGreaterThan(ISSUE_WEIGHTS.closed * 0.9);
  });

  it('counts a lunch in the evening like no lunch', () => {
    const lunch = (time: string) => weight(at('lunch', time, { type: 'food' }), 'lunch');
    expect(lunch('14:30')).toBe(0);
    expect(lunch('15:30')).toBe(ISSUE_WEIGHTS.mealtime);
    expect(lunch('19:00')).toBe(ISSUE_WEIGHTS.closed);
  });

  it('counts a dinner after half past nine as late, however long the day goes on', () => {
    const dinner = (time: string) =>
      weight(at('dinner', time, { type: 'food' }), 'dinner', undefined, '01:00');
    expect(dinner('21:30')).toBe(0);
    expect(dinner('22:05')).toBe(ISSUE_WEIGHTS.mealtime);
  });
});
