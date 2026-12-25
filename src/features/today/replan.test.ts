import { describe, expect, it } from 'vitest';
import { applyOps } from '../../../shared/engine/ops.ts';
import type { Activity, Itinerary, OpeningHours } from '../../../shared/schemas.ts';
import { sampleActivity, sampleItinerary } from '../../test/msw/fixtures.ts';
import { planReplan, planWrapUp, skipOps, type ReplanRequest } from './replan.ts';

const at = (hours: number, minutes = 0) => hours * 60 + minutes;

/** Day 1: Duomo 09:00, lunch 12:30, Uffizi 14:30, an hour each. */
function request(over: Partial<ReplanRequest> = {}): ReplanRequest {
  return {
    itinerary: sampleItinerary(),
    dayNumber: 1,
    nowMin: at(12, 15),
    mode: { kind: 'late', delayMinutes: 30 },
    startId: 'lunch',
    doneIds: new Set(['duomo']),
    bookedIds: new Set(),
    ...over,
  };
}

function withStops(dayNumber: number, change: (activities: Activity[]) => Activity[]): Itinerary {
  const base = sampleItinerary();
  return {
    ...base,
    days: base.days.map((d) => (d.dayNumber === dayNumber ? { ...d, activities: change(d.activities) } : d)),
  };
}

const patched = (dayNumber: number, id: string, patch: Partial<Activity>) =>
  withStops(dayNumber, (list) => list.map((a) => (a.id === id ? { ...a, ...patch } : a)));

const timesOf = (itinerary: Itinerary, dayNumber = 1) =>
  itinerary.days[dayNumber - 1]!.activities.map((a) => `${a.id} ${a.time}`);

/** Open every day from 08:00 until `closeHour`. */
const openUntil = (closeHour: number): OpeningHours => ({
  periods: Array.from({ length: 7 }, (_, i) => ({
    open: { day: i, hour: 8, minute: 0 },
    close: { day: i, hour: closeHour, minute: 0 },
  })),
});

describe('running late', () => {
  it('moves the next stop by the delay and lets the gaps absorb the rest', () => {
    const plan = planReplan(request())!;
    expect(timesOf(plan.itinerary)).toEqual(['duomo 09:00', 'lunch 13:00', 'uffizi 14:30']);
    expect(plan.rows.map((r) => [r.activityId, r.before, r.after, r.fate])).toEqual([
      ['lunch', '12:30', '13:00', 'moved'],
      ['uffizi', '14:30', '14:30', 'same'],
    ]);
    expect(plan.issues).toEqual([]);
    expect(plan.blocker).toBeNull();
    expect(plan.changed).toBe(true);
  });

  it('pushes later stops when the delay does not fit in the gap', () => {
    const plan = planReplan(request({ mode: { kind: 'late', delayMinutes: 90 } }))!;
    expect(timesOf(plan.itinerary)).toEqual(['duomo 09:00', 'lunch 14:00', 'uffizi 15:15']);
  });

  it('applies exactly what it previewed', () => {
    const plan = planReplan(request({ mode: { kind: 'late', delayMinutes: 90 } }))!;
    const applied = applyOps(sampleItinerary(), plan.ops).itinerary;
    expect(applied.days).toEqual(plan.itinerary.days);
  });

  it('never moves a stop before now', () => {
    const plan = planReplan(request({ nowMin: at(13, 52), mode: { kind: 'late', delayMinutes: 15 } }))!;
    expect(plan.rows[0]!.after).toBe('13:55');
  });

  it('says nothing changes when the plan already absorbs it', () => {
    const plan = planReplan(
      request({ nowMin: at(10, 0), startId: 'uffizi', mode: { kind: 'late', delayMinutes: 0 } }),
    )!;
    expect(plan.changed).toBe(false);
  });
});

describe('booked and locked stops', () => {
  const booked = () => patched(1, 'uffizi', { bookingRequired: true });

  it('keeps the booking and moves what runs into it to afterwards', () => {
    const plan = planReplan(request({ itinerary: booked(), mode: { kind: 'late', delayMinutes: 90 } }))!;
    expect(timesOf(plan.itinerary)).toEqual(['duomo 09:00', 'uffizi 14:30', 'lunch 15:45']);
    expect(plan.issues).toEqual([
      expect.objectContaining({ activityId: 'lunch', kind: 'collision', choice: 'after' }),
    ]);
    expect(plan.rows.find((r) => r.activityId === 'uffizi')).toMatchObject({
      fate: 'held',
      held: 'booked',
      after: '14:30',
    });
    expect(plan.blocker).toBeNull();
  });

  it('treats a booking the traveler ticked off the same way', () => {
    const plan = planReplan(
      request({ bookedIds: new Set(['uffizi']), mode: { kind: 'late', delayMinutes: 90 } }),
    )!;
    expect(plan.itinerary.days[0]!.activities.find((a) => a.id === 'uffizi')!.time).toBe('14:30');
  });

  it('offers to move it to the next day or to skip it instead', () => {
    const base = request({ itinerary: booked(), mode: { kind: 'late', delayMinutes: 90 } });
    const offered = planReplan(base)!.issues[0]!;
    expect(offered.options).toEqual(['after', 'tomorrow', 'skip']);

    const tomorrow = planReplan({ ...base, choices: { lunch: 'tomorrow' } })!;
    expect(timesOf(tomorrow.itinerary)).toEqual(['duomo 09:00', 'uffizi 14:30']);
    expect(timesOf(tomorrow.itinerary, 2).map((s) => s.split(' ')[0])).toEqual(['boboli', 'gelato', 'lunch']);
    // Nothing already on the next day is pushed around to make room.
    expect(timesOf(tomorrow.itinerary, 2)).toContain('boboli 10:00');
    expect(timesOf(tomorrow.itinerary, 2)).toContain('gelato 13:00');
    expect(tomorrow.rows[0]).toMatchObject({ activityId: 'lunch', fate: 'tomorrow' });
    // The issue stays listed, so the choice can be changed back.
    expect(tomorrow.issues[0]).toMatchObject({ activityId: 'lunch', choice: 'tomorrow' });

    const skipped = planReplan({ ...base, choices: { lunch: 'skip' } })!;
    expect(timesOf(skipped.itinerary)).toEqual(['duomo 09:00', 'uffizi 14:30']);
    expect(skipped.rows[0]).toMatchObject({ fate: 'skipped', after: null });
  });

  it('can shorten a visit to fit in front of the booking', () => {
    const base = request({
      itinerary: patched(1, 'uffizi', { bookingRequired: true }),
      mode: { kind: 'late', delayMinutes: 45 },
      choices: { lunch: 'shorten' },
    });
    const plan = planReplan(base)!;
    const lunch = plan.itinerary.days[0]!.activities.find((a) => a.id === 'lunch')!;
    expect(lunch).toMatchObject({ time: '13:15', durationMinutes: 60 });
    // 13:15 + 60 + 15 minutes' walk is exactly 14:30: it fits, so there is nothing to shorten.
    expect(plan.issues).toEqual([]);

    const tighter = planReplan({ ...base, mode: { kind: 'late', delayMinutes: 60 } })!;
    expect(tighter.itinerary.days[0]!.activities.find((a) => a.id === 'lunch')).toMatchObject({
      time: '13:30',
      durationMinutes: 45,
    });
    expect(tighter.rows[0]).toMatchObject({ shortened: true, minutes: 45 });
    expect(tighter.blocker).toBeNull();
  });

  it('never moves a locked stop, even when a delay reaches past it', () => {
    const plan = planReplan(
      request({
        itinerary: patched(1, 'uffizi', { isLocked: true }),
        mode: { kind: 'late', delayMinutes: 180 },
      }),
    )!;
    expect(plan.itinerary.days[0]!.activities.find((a) => a.id === 'uffizi')!.time).toBe('14:30');
    expect(plan.blocker).toBeNull();
  });

  it('asks for a decision rather than dropping a stop that cannot go before a departure', () => {
    const itinerary = withStops(2, (list) => [
      ...list,
      sampleActivity({ id: 'train', time: '15:00', title: 'Train home', type: 'transport' }),
    ]);
    const base = request({
      itinerary,
      dayNumber: 2,
      startId: 'gelato',
      doneIds: new Set(['boboli']),
      nowMin: at(12, 50),
      mode: { kind: 'late', delayMinutes: 90 },
    });
    const plan = planReplan(base)!;
    // Nothing can follow a departure, and there is no next day to move it to.
    expect(plan.issues[0]).toMatchObject({ kind: 'collision', choice: null, options: ['skip'] });
    expect(plan.blocker).toMatch(/Choose what to do with “Gelateria”/);
    expect(planReplan({ ...base, choices: { gelato: 'skip' } })!.blocker).toBeNull();
  });
});

describe('closing times and the end of the day', () => {
  it('flags a visit that now runs past closing time and can shorten it', () => {
    const base = request({
      mode: { kind: 'late', delayMinutes: 90 },
      hours: { uffizi: openUntil(16) },
    });
    const plan = planReplan(base)!;
    expect(plan.issues).toEqual([
      expect.objectContaining({ activityId: 'uffizi', kind: 'closes-early', choice: 'keep' }),
    ]);
    expect(plan.issues[0]!.message).toContain('closes at 16:00');
    const shorter = planReplan({ ...base, choices: { uffizi: 'shorten' } })!;
    expect(shorter.itinerary.days[0]!.activities.at(-1)).toMatchObject({
      time: '15:15',
      durationMinutes: 45,
    });
  });

  it('flags a stop that would be closed altogether', () => {
    const plan = planReplan(
      request({ mode: { kind: 'late', delayMinutes: 90 }, hours: { uffizi: openUntil(15) } }),
    )!;
    expect(plan.issues[0]).toMatchObject({ kind: 'closed', choice: 'keep' });
  });

  it('flags a stop that newly ends after the day is meant to', () => {
    const plan = planReplan(
      request({ mode: { kind: 'late', delayMinutes: 90 }, preferences: { dayEnd: '16:00' } }),
    )!;
    expect(plan.issues[0]).toMatchObject({ activityId: 'uffizi', kind: 'day-end', choice: 'keep' });
  });

  it('moves what would run past midnight to the next day, and says so', () => {
    const itinerary = patched(1, 'uffizi', { time: '22:00' });
    const plan = planReplan(
      request({
        itinerary,
        startId: 'uffizi',
        nowMin: at(21, 30),
        mode: { kind: 'late', delayMinutes: 90 },
      }),
    )!;
    expect(plan.issues[0]).toMatchObject({ kind: 'past-midnight', choice: 'tomorrow' });
    expect(plan.rows[0]).toMatchObject({ fate: 'tomorrow' });
    expect(plan.blocker).toBeNull();
  });
});

describe('start from now', () => {
  it('pulls sights earlier but keeps meals at their time', () => {
    const itinerary = withStops(1, (list) => [
      list[0]!,
      sampleActivity({ id: 'campanile', time: '11:00', title: 'Bell tower', type: 'culture' }),
      list[1]!,
      list[2]!,
    ]);
    const plan = planReplan(
      request({ itinerary, startId: 'campanile', nowMin: at(10, 0), mode: { kind: 'now' } }),
    )!;
    expect(timesOf(plan.itinerary)).toEqual([
      'duomo 09:00',
      'campanile 10:15',
      'lunch 12:30',
      'uffizi 13:45',
    ]);
  });

  it('cuts short the stop under way and allows for the walk to the next', () => {
    const plan = planReplan(request({ startId: 'uffizi', nowMin: at(13, 2), mode: { kind: 'now' } }))!;
    // Leaving lunch at 13:05, plus 15 minutes' travel.
    expect(plan.rows).toEqual([
      expect.objectContaining({ activityId: 'lunch', shortened: true, minutes: 35 }),
      expect.objectContaining({ activityId: 'uffizi', after: '13:20' }),
    ]);
    expect(plan.blocker).toBeNull();
  });

  it('starts a missed first stop now and shifts the day', () => {
    const plan = planReplan(
      request({ startId: 'duomo', doneIds: new Set(), nowMin: at(12, 0), mode: { kind: 'now' } }),
    )!;
    expect(timesOf(plan.itinerary)).toEqual(['duomo 12:00', 'lunch 13:15', 'uffizi 14:30']);
  });

  it('leaves a stop that was ticked off early out of the way', () => {
    const plan = planReplan(
      request({
        startId: 'lunch',
        doneIds: new Set(['duomo', 'uffizi']),
        nowMin: at(12, 15),
        mode: { kind: 'late', delayMinutes: 30 },
      }),
    )!;
    expect(plan.rows.map((r) => r.activityId)).toEqual(['lunch']);
    expect(timesOf(plan.itinerary)).toEqual(['duomo 09:00', 'uffizi 11:15', 'lunch 13:00']);
  });
});

describe('done for today', () => {
  const wrap = (over: Partial<Parameters<typeof planWrapUp>[0]> = {}) =>
    planWrapUp({
      itinerary: sampleItinerary(),
      dayNumber: 1,
      ids: new Set(['lunch', 'uffizi']),
      doneIds: new Set(['duomo']),
      bookedIds: new Set(),
      ...over,
    })!;

  it('moves the rest to the next day in one go, without disturbing it', () => {
    const result = wrap();
    expect(result.toDayNumber).toBe(2);
    expect(result.blocker).toBeNull();
    expect(result.itinerary.days[0]!.activities.map((a) => a.id)).toEqual(['duomo']);
    const tomorrow = timesOf(result.itinerary, 2);
    expect(tomorrow).toHaveLength(4);
    expect(tomorrow).toContain('boboli 10:00');
    expect(tomorrow).toContain('gelato 13:00');
    expect(applyOps(sampleItinerary(), result.ops).itinerary.days).toEqual(result.itinerary.days);
  });

  it('leaves booked and locked stops where they are', () => {
    const result = wrap({ itinerary: patched(1, 'uffizi', { bookingRequired: true }) });
    expect(result.itinerary.days[0]!.activities.map((a) => `${a.id} ${a.time}`)).toEqual([
      'duomo 09:00',
      'uffizi 14:30',
    ]);
  });

  it('removes them on the last day, and only the ones chosen', () => {
    const result = wrap({ dayNumber: 2, ids: new Set(['gelato']), doneIds: new Set() });
    expect(result.toDayNumber).toBeUndefined();
    expect(timesOf(result.itinerary, 2)).toEqual(['boboli 10:00']);
  });
});

describe('skip', () => {
  it('takes one stop out without pulling any other earlier', () => {
    const day = sampleItinerary().days[0]!;
    const result = applyOps(sampleItinerary(), skipOps(day, 'lunch')).itinerary;
    expect(timesOf(result)).toEqual(['duomo 09:00', 'uffizi 14:30']);
  });
});
