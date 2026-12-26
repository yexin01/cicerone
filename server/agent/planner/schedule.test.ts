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

  it('holds a stop at the hour the traveler gave it, whatever the time of day', () => {
    expect(filed(at('tour', '15:30'))).toEqual(['any', undefined]);
    expect(filed(at('tour', '15:30', { timeChosen: true }))).toEqual(['any', 930]);
    expect(filed(at('early lunch', '11:15', { type: 'food', timeChosen: true }))).toEqual(['lunch', 675]);
    expect(filed(at('bar', '00:30', { type: 'nightlife', timeChosen: true }))).toEqual(['night', 1470]);
  });

  it('gives up an evening the planner chose for a view by day, but not one the traveler chose', () => {
    const sunset = { type: 'nature', tags: ['outdoor', 'evening'] } as const;
    expect(filed(at('view', '18:45', { ...sunset, tags: [...sunset.tags] }))).toEqual(['evening', 1125]);
    expect(filed(at('view', '18:45', { ...sunset, tags: [...sunset.tags], timeChosen: true }))).toEqual([
      'any',
      1125,
    ]);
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
});

describe('dayIssues', () => {
  const weight = (stop: Activity, slot: Slot, opening?: OpeningHours) =>
    dayIssues(
      { date: MONDAY, dayNumber: 1, activities: [stop] },
      { window: dayWindow({}), hours: () => opening, slot: () => slot },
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
});
