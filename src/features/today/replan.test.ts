import { describe, expect, it } from 'vitest';
import { applyOps } from '../../../shared/engine/ops.ts';
import { timelineStarts } from '../../../shared/engine/schedule.ts';
import { formatTime } from '../../../shared/engine/time.ts';
import type { Activity, Itinerary, OpeningHours } from '../../../shared/schemas.ts';
import { sampleActivity, sampleItinerary } from '../../test/msw/fixtures.ts';
import { EXACT, planInsert, planReplan, planWrapUp, type Choice, type ReplanRequest } from './replan.ts';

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

const legOf = (durationMinutes: number): Activity['leg'] => ({
  options: [{ id: 'walk', mode: 'walk', label: 'Walk', durationMinutes, source: 'osrm' }],
  selectedOptionId: 'walk',
});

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
    const applied = applyOps(sampleItinerary(), plan.ops, EXACT).itinerary;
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
      held: 'to-book',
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
    // As near to its usual time as it fits, without pushing around what is already on that day.
    expect(timesOf(tomorrow.itinerary, 2)).toEqual(['boboli 10:00', 'lunch 11:40', 'gelato 13:00']);
    expect(tomorrow.rows[0]).toMatchObject({ activityId: 'lunch', fate: 'tomorrow' });
    // The issue stays listed, so the choice can be changed back.
    expect(tomorrow.issues[0]).toMatchObject({ activityId: 'lunch', choice: 'tomorrow' });

    const skipped = planReplan({ ...base, choices: { lunch: 'skip' } })!;
    expect(timesOf(skipped.itinerary)).toEqual(['duomo 09:00', 'uffizi 14:30']);
    expect(skipped.rows[0]).toMatchObject({ fate: 'skipped', after: null });
  });

  it('does not turn lunch into dinner by itself', () => {
    const itinerary = patched(1, 'uffizi', { bookingRequired: true, durationMinutes: 150 });
    const base = request({ itinerary, mode: { kind: 'late', delayMinutes: 90 } });
    const plan = planReplan(base)!;
    expect(plan.issues[0]).toMatchObject({ activityId: 'lunch', kind: 'collision', choice: null });
    expect(plan.blocker).toBe('Choose what to do with “Trattoria Mario”.');
    // The preview still shows the booking where it is, and there is nothing to apply.
    expect(plan.rows.map((r) => [r.activityId, r.after, r.fate])).toEqual([
      ['lunch', null, 'undecided'],
      ['uffizi', '14:30', 'held'],
    ]);
    expect(plan.ops).toEqual([]);
    // It can still be asked for.
    const after = planReplan({ ...base, choices: { lunch: 'after' } })!;
    expect(timesOf(after.itinerary)).toEqual(['duomo 09:00', 'uffizi 14:30', 'lunch 17:15']);
    expect(after.blocker).toBeNull();
  });

  it('never previews a booked stop at another time, whatever is left undecided', () => {
    const itinerary = withStops(1, (list) => [
      list[0]!,
      list[1]!,
      sampleActivity({ id: 'cafe', time: '13:45', title: 'Cafe', type: 'food', durationMinutes: 30 }),
      { ...list[2]!, bookingRequired: true, durationMinutes: 150 },
      sampleActivity({ id: 'tower', time: '17:15', title: 'Tower', type: 'culture', bookingRequired: true }),
    ]);
    for (const delayMinutes of [30, 60, 90, 180, 300]) {
      const plan = planReplan(request({ itinerary, mode: { kind: 'late', delayMinutes } }))!;
      for (const row of plan.rows.filter((r) => r.held)) expect(row.after).toBe(row.before);
    }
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

  it('passes a delay on to what follows a booking that stays where it is', () => {
    const late = (delayMinutes: number) =>
      planReplan(
        request({
          itinerary: patched(1, 'duomo', { bookingRequired: true }),
          nowMin: at(8),
          startId: 'duomo',
          doneIds: new Set(),
          mode: { kind: 'late', delayMinutes },
        }),
      )!;
    expect(late(60).changed).toBe(false);
    // not there before 13:00, so lunch cannot be at 12:30
    expect(timesOf(late(240).itinerary)).toEqual(['duomo 09:00', 'lunch 13:00', 'uffizi 14:30']);
    expect(timesOf(late(360).itinerary)).toEqual(['duomo 09:00', 'lunch 15:00', 'uffizi 16:15']);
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

  it('does not put a stop after a booking when it is closed by then, unless asked to', () => {
    const itinerary = withStops(1, () => [
      sampleActivity({ id: 'gallery', time: '13:00', title: 'Gallery', type: 'culture' }),
      sampleActivity({ id: 'tour', time: '14:15', title: 'Tour', type: 'culture', bookingRequired: true }),
      sampleActivity({ id: 'park', time: '17:00', title: 'Park', type: 'nature' }),
    ]);
    const base = request({
      itinerary,
      nowMin: at(12, 50),
      startId: 'gallery',
      doneIds: new Set(),
      hours: { gallery: openUntil(15) },
    });
    // The tour ends at 15:15 and the gallery shuts at 15:00.
    const plan = planReplan(base)!;
    expect(plan.issues[0]).toMatchObject({ activityId: 'gallery', kind: 'collision', choice: 'tomorrow' });
    expect(plan.rows[0]).toMatchObject({ activityId: 'gallery', fate: 'tomorrow' });
    expect(plan.issues[0]!.message).not.toContain('closed');

    const asked = planReplan({ ...base, choices: { gallery: 'after' } })!;
    expect(asked.rows[0]).toMatchObject({ activityId: 'gallery', after: '15:30', fate: 'moved' });
    expect(asked.issues[0]!.message).toContain('“Gallery” is closed at 15:30.');

    // With no other day to go to, that is the traveler's decision.
    const last = planReplan({ ...base, itinerary: { ...itinerary, days: itinerary.days.slice(0, 1) } })!;
    expect(last.issues[0]).toMatchObject({ activityId: 'gallery', choice: null });
    expect(last.blocker).toBe('Choose what to do with “Gallery”.');
  });

  it('says so when a stop is closed on the day it would move to', () => {
    const weekday = new Date(`${sampleItinerary().days[1]!.date}T00:00:00Z`).getUTCDay();
    const closedNextDay: OpeningHours = {
      periods: openUntil(17).periods.filter((p) => p.open.day !== weekday),
    };
    const base = request({
      mode: { kind: 'late', delayMinutes: 180 },
      startId: 'uffizi',
      hours: { uffizi: closedNextDay },
      choices: { uffizi: 'tomorrow' },
    });
    const plan = planReplan(base)!;
    expect(plan.rows[0]).toMatchObject({ activityId: 'uffizi', fate: 'tomorrow' });
    expect(plan.issues[0]!.message).toContain('closed the next day');
  });

  it('leaves the choice to the traveler when the next day is full', () => {
    const base = request({
      itinerary: patched(1, 'uffizi', { time: '22:30' }),
      startId: 'uffizi',
      nowMin: at(22, 10),
      mode: { kind: 'late', delayMinutes: 60 },
    });
    expect(planReplan(base)!.issues[0]).toMatchObject({ kind: 'past-midnight', choice: 'tomorrow' });

    const full = structuredClone(base.itinerary);
    full.days[1]!.activities = dayOf(
      'a 09:00 240 culture | b 13:15 300 culture | c 18:30 300 culture',
    ).days[0]!.activities;
    const plan = planReplan({ ...base, itinerary: full })!;
    expect(plan.issues[0]).toMatchObject({ kind: 'past-midnight', choice: null });
    expect(plan.blocker).toBe('Choose what to do with “Uffizi”.');
    const asked = planReplan({ ...base, itinerary: full, choices: { uffizi: 'tomorrow' } })!;
    expect(asked.blocker).toBeNull();
    expect(asked.issues[0]!.message).toContain('The next day is full: “Uffizi” would be at 23:45.');
  });

  it('takes a warning back once another decision has made it untrue', () => {
    const base = request({
      itinerary: withStops(1, (list) => [
        list[0]!,
        list[1]!,
        sampleActivity({ id: 'market', time: '13:45', title: 'Market', type: 'shopping' }),
        list[2]!,
      ]),
      mode: { kind: 'late', delayMinutes: 90 },
      hours: { market: openUntil(15), uffizi: openUntil(17) },
    });
    expect(planReplan(base)!.issues.map((i) => `${i.activityId} ${i.kind}`)).toEqual([
      'market closed',
      'uffizi closes-early',
    ]);
    // Without the market the Uffizi starts at 15:15, with all the time it needs.
    const lighter = planReplan({ ...base, choices: { market: 'skip' } })!;
    expect(timesOf(lighter.itinerary)).toContain('uffizi 15:15');
    expect(lighter.issues.map((i) => `${i.activityId} ${i.kind}`)).toEqual(['market closed']);
  });

  it('sends no more to the next day than it has to when the evening runs out', () => {
    const itinerary = withStops(1, () => [
      sampleActivity({
        id: 'concert',
        time: '19:00',
        title: 'Concert',
        type: 'culture',
        durationMinutes: 120,
      }),
      sampleActivity({ id: 'dinner', time: '21:15', title: 'Dinner', type: 'food', durationMinutes: 90 }),
      sampleActivity({ id: 'walk', time: '23:00', title: 'Walk', type: 'leisure', durationMinutes: 45 }),
    ]);
    const plan = planReplan(
      request({
        itinerary,
        nowMin: at(18, 50),
        startId: 'concert',
        doneIds: new Set(),
        mode: { kind: 'late', delayMinutes: 90 },
      }),
    )!;
    // Once dinner has made way there is time for the walk.
    expect(plan.rows.map((r) => [r.activityId, r.fate, r.after])).toEqual([
      ['concert', 'moved', '20:30'],
      ['dinner', 'tomorrow', '21:15'],
      ['walk', 'same', '23:00'],
    ]);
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

  it('leaves a view at sunset where it is', () => {
    const itinerary = patched(1, 'uffizi', { time: '18:45', type: 'nature', tags: ['outdoor', 'evening'] });
    const plan = planReplan(
      request({ itinerary, startId: 'lunch', nowMin: at(11, 0), mode: { kind: 'now' } }),
    )!;
    expect(timesOf(plan.itinerary).at(-1)).toBe('uffizi 18:45');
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
    // Each is a walk of ten minutes from the one before.
    expect(timesOf(plan.itinerary)).toEqual(['duomo 12:00', 'lunch 13:10', 'uffizi 14:25']);
  });

  it('never pulls a stop into the past, even when the start is a booking that stays', () => {
    const itinerary = dayOf('s0 09:00 60 culture | s1 12:00 60 culture B | s2 16:00 60 shopping');
    const from = (nowMin: number) =>
      planReplan(
        request({ itinerary, startId: 's1', doneIds: new Set(['s0']), nowMin, mode: { kind: 'now' } }),
      )!;
    // still to come: no earlier than now
    expect(timesOf(from(at(14, 0)).itinerary)).toEqual(['s0 09:00', 's1 12:00', 's2 14:00']);
    // already under way: it keeps the time it began
    expect(timesOf(from(at(16, 40)).itinerary)).toEqual(['s0 09:00', 's1 12:00', 's2 16:00']);
  });

  it('waits for the doors rather than arriving before a place opens', () => {
    const opensAtNoon: OpeningHours = {
      periods: Array.from({ length: 7 }, (_, i) => ({
        open: { day: i, hour: 12, minute: 0 },
        close: { day: i, hour: 18, minute: 0 },
      })),
    };
    const plan = planReplan(
      request({
        startId: 'uffizi',
        doneIds: new Set(['duomo', 'lunch']),
        nowMin: at(10, 2),
        mode: { kind: 'now' },
        hours: { uffizi: opensAtNoon },
      }),
    )!;
    expect(plan.rows.find((r) => r.activityId === 'uffizi')!.after).toBe('12:00');
    expect(plan.issues).toEqual([]);
  });

  it('gives round times when the way there is an odd number of minutes', () => {
    const itinerary = patched(1, 'lunch', { leg: legOf(18) });
    const plan = planReplan(
      request({ itinerary, startId: 'uffizi', nowMin: at(13, 2), mode: { kind: 'now' } }),
    )!;
    expect(plan.rows.at(-1)!.after).toBe('13:25');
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

/** "s0 09:15 105 culture | s1 12:30 75 nightlife B": B is booked, L is locked. */
function dayOf(lines: string): Itinerary {
  return withStops(1, () =>
    lines.split(' | ').map((line) => {
      const [id, time, minutes, type, flag] = line.split(' ');
      return sampleActivity({
        id: id!,
        time: time!,
        title: id!,
        type: type as Activity['type'],
        durationMinutes: Number(minutes),
        bookingRequired: flag === 'B',
        isLocked: flag === 'L',
      });
    }),
  );
}

const fateOf = (plan: ReturnType<typeof planReplan>) =>
  plan!.rows.map((r) => `${r.activityId} ${r.after} ${r.fate}`);

describe('awkward days', () => {
  it('keeps a stop ticked off early from pushing a booking', () => {
    const plan = planReplan(
      request({
        itinerary: dayOf(
          's0 09:15 105 culture | s1 12:30 75 nightlife B | s2 14:00 45 culture | s3 16:00 105 nature',
        ),
        nowMin: at(13, 44),
        mode: { kind: 'late', delayMinutes: 110 },
        startId: 's2',
        doneIds: new Set(['s3']),
      }),
    )!;
    expect(plan.blocker).toBeNull();
    expect(plan.itinerary.days[0]!.activities.find((a) => a.id === 's1')!.time).toBe('12:30');
  });

  it('never sets a stop ticked off early on top of another that is over', () => {
    const itinerary = dayOf(
      's0 09:00 90 culture | s1 11:00 45 culture | s2 12:30 75 food | s3 14:00 60 culture | s4 16:00 120 culture | s5 20:00 90 food B',
    );
    const plan = planReplan(
      request({ itinerary, nowMin: at(15, 10), startId: 's3', doneIds: new Set(['s0', 's1', 's2', 's4']) }),
    )!;
    expect(plan.blocker).toBeNull();
    const times = timesOf(plan.itinerary);
    for (const was of ['s0 09:00', 's1 11:00', 's2 12:30', 's5 20:00']) expect(times).toContain(was);

    // Pushing what is over used to reach the booked dinner, with nothing left to choose.
    const evening = planReplan(
      request({
        itinerary: dayOf(
          's0 09:30 90 culture | s1 11:15 45 culture | s2 12:30 75 food | s3 14:00 120 culture | s4 16:30 60 nature | s5 19:00 75 food B | s6 20:45 120 leisure',
        ),
        nowMin: at(15, 23),
        mode: { kind: 'late', delayMinutes: 10 },
        startId: 's4',
        doneIds: new Set(['s0', 's1', 's2', 's6']),
      }),
    )!;
    expect(evening.blocker).toBeNull();
    expect(fateOf(evening)).toEqual(['s4 16:40 moved', 's5 19:00 held']);
  });

  it('can start from a stop left over from the morning without disturbing a booking', () => {
    const plan = planReplan(
      request({
        itinerary: dayOf(
          's0 08:30 60 nature | s1 11:00 75 shopping B | s2 13:15 45 nature | s4 17:45 45 shopping L',
        ),
        nowMin: at(10, 14),
        mode: { kind: 'late', delayMinutes: 90 },
        startId: 's0',
        doneIds: new Set(['s4']),
      }),
    )!;
    expect(plan.blocker).toBeNull();
    expect(fateOf(plan)).toEqual(['s0 12:30 moved', 's1 11:00 held', 's2 13:45 moved']);
    expect(plan.itinerary.days[0]!.activities.find((a) => a.id === 's4')!.time).toBe('17:45');
  });

  it('allows for the way to a booking once a stop in between has made way', () => {
    const plan = planReplan(
      request({
        itinerary: dayOf(
          's1 11:15 75 nightlife | s2 13:00 135 nature | s3 16:00 30 food | s4 17:30 75 culture B',
        ),
        nowMin: at(15, 43),
        mode: { kind: 'now' },
        startId: 's2',
        doneIds: new Set(),
        choices: { s2: 'shorten' },
      }),
    )!;
    expect(plan.blocker).toBeNull();
    expect(plan.rows.find((r) => r.activityId === 's4')!.after).toBe('17:30');
    const shortened = plan.rows.find((r) => r.activityId === 's2')!;
    expect(shortened).toMatchObject({ after: '16:00', shortened: true, minutes: 75 });
  });

  it('gives a stop pushed past midnight its true time', () => {
    const itinerary = dayOf('d 19:00 90 food | j 23:30 90 nightlife | k 01:15 60 nightlife');
    const late = planReplan(
      request({
        itinerary,
        nowMin: at(23, 20),
        mode: { kind: 'late', delayMinutes: 45 },
        startId: 'j',
        doneIds: new Set(['d']),
      }),
    )!;
    expect(late.blocker).toBeNull();
    expect(timesOf(late.itinerary)).toEqual(['d 19:00', 'j 00:15', 'k 02:00']);
    expect(timelineStarts(late.itinerary.days[0]!.activities)).toEqual([at(19), at(24, 15), at(26)]);

    // Also when it is midnight already.
    const now = planReplan(
      request({
        itinerary,
        nowMin: at(24, 10),
        mode: { kind: 'now' },
        startId: 'j',
        doneIds: new Set(['d']),
      }),
    )!;
    expect(now.blocker).toBeNull();
    expect(timesOf(now.itinerary)).toEqual(['d 19:00', 'j 00:10', 'k 01:55']);

    // Each has its own time, rather than all of them 23:59.
    const evening = planReplan(
      request({
        itinerary: dayOf('d 20:30 120 food | b 22:45 75 nightlife | c 00:15 90 nightlife'),
        nowMin: at(20, 30),
        mode: { kind: 'late', delayMinutes: 90 },
        startId: 'd',
        doneIds: new Set(),
        choices: { d: 'keep' },
      }),
    )!;
    expect(timesOf(evening.itinerary)).toEqual(['d 22:00', 'b 00:15', 'c 01:45']);
  });

  it('gives nothing a new time in the past, even behind a booking that has begun', () => {
    const plan = planReplan(
      request({
        itinerary: dayOf('s0 14:00 120 culture B | s1 15:00 60 nature | s2 20:00 90 food'),
        nowMin: at(17, 30),
        mode: { kind: 'late', delayMinutes: 30 },
        startId: 's0',
        doneIds: new Set(),
      }),
    )!;
    expect(timesOf(plan.itinerary)).toEqual(['s0 14:00', 's1 17:30', 's2 20:00']);
  });

  it('does not cut short the stop under way for a booking that stays where it is', () => {
    const plan = planReplan(
      request({
        itinerary: dayOf('s0 12:30 60 food | s1 13:45 120 culture B | s2 16:15 90 nature'),
        nowMin: at(12, 30),
        mode: { kind: 'now' },
        startId: 's1',
        doneIds: new Set(),
      }),
    )!;
    expect(plan.itinerary.days[0]!.activities[0]).toMatchObject({ time: '12:30', durationMinutes: 60 });
    expect(plan.rows.map((r) => r.activityId)).toEqual(['s1', 's2']);
  });

  it('keeps the order of the stops that go after the same booking', () => {
    const plan = planReplan(
      request({
        itinerary: dayOf(
          's0 10:00 60 culture | s1 11:15 45 nature | s2 12:15 90 culture B | s3 20:00 60 food',
        ),
        // Both were missed.
        nowMin: at(12, 5),
        mode: { kind: 'late', delayMinutes: 30 },
        startId: 's0',
        doneIds: new Set(),
      }),
    )!;
    expect(timesOf(plan.itinerary).map((t) => t.split(' ')[0])).toEqual(['s2', 's0', 's1', 's3']);
  });

  it('leaves two stops further on where they are, however tight it is between them', () => {
    const itinerary = dayOf('s0 10:00 60 culture | s1 14:00 60 culture | s2 15:10 60 culture');
    itinerary.days[0]!.activities[1]!.leg = legOf(25);
    const ask = request({ itinerary, nowMin: at(9, 50), startId: 's0', doneIds: new Set() });
    expect(timesOf(planReplan(ask)!.itinerary)).toEqual(['s0 10:30', 's1 14:00', 's2 15:10']);
    // Once the first of them moves, the way between them counts.
    const late = planReplan({ ...ask, startId: 's1', mode: { kind: 'late', delayMinutes: 10 } })!;
    expect(timesOf(late.itinerary)).toEqual(['s0 10:00', 's1 14:10', 's2 15:35']);

    const find = { title: 'Kiosk', type: 'food' as const, durationMinutes: 30 };
    const added = planInsert(itinerary, 1, find, at(16, 30), new Set())!;
    expect(added).toMatchObject({ time: '16:30', shifts: [] });
  });

  it('puts a find behind the booking it is in the way of, but not off until tonight', () => {
    const find = { title: 'Kiosk', type: 'food' as const, durationMinutes: 60 };
    const tour = dayOf('s0 10:00 60 culture | s1 11:30 90 culture B | s2 17:00 60 culture');
    expect(planInsert(tour, 1, find, at(11, 5), new Set())).toMatchObject({ time: '13:15', shifts: [] });
    // An hour more does not fit before dinner, and after it is ten hours away.
    const full = dayOf(
      's0 11:15 60 culture | s1 12:30 180 culture | s2 15:45 180 culture | s3 19:00 90 food B',
    );
    expect(planInsert(full, 1, find, at(12, 15), new Set())).toBeNull();
  });

  it('adds a find after now when it is past midnight', () => {
    const itinerary = dayOf('d 19:00 90 food | j 23:00 90 nightlife');
    const bar = { title: 'Bar', type: 'nightlife' as const, durationMinutes: 45 };
    const past = planInsert(itinerary, 1, bar, at(24, 40), new Set());
    // The bar before it ends at 00:30, and there is the walk.
    expect(past).toMatchObject({ time: '00:45' });
    const added = applyOps(itinerary, past!.ops, EXACT).itinerary.days[0]!;
    expect(timelineStarts(added.activities).at(-1)).toBe(at(24, 45));
  });

  it('keeps its promises on any day: bookings stay, nothing clashes with them or goes unsaid', () => {
    // A fixed seed, so that a failure can be repeated.
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const types: Activity['type'][] = ['food', 'culture', 'nature', 'nightlife', 'shopping'];
    const broken: string[] = [];

    for (let run = 0; run < 400; run++) {
      let clockMin = at(8) + rnd(8) * 15;
      const lines: string[] = [];
      for (let i = 0, n = 2 + rnd(6); i < n && clockMin < at(23); i++) {
        const minutes = 30 + rnd(8) * 15;
        const time = formatTime(clockMin);
        const flag = rnd(4) === 0 ? ' B' : rnd(10) === 0 ? ' L' : '';
        lines.push(`s${i} ${time} ${minutes} ${types[rnd(types.length)]!}${flag}`);
        clockMin += minutes + 15 + rnd(6) * 15;
      }
      const itinerary = dayOf(lines.join(' | '));
      const stops = itinerary.days[0]!.activities;
      const doneIds = new Set(rnd(3) === 0 ? [stops[rnd(stops.length)]!.id] : []);
      const startId = stops[rnd(stops.length)]!.id;
      if (doneIds.has(startId)) continue;
      const ask = request({
        itinerary,
        nowMin: at(8) + rnd(14 * 60),
        mode: rnd(2) ? { kind: 'late', delayMinutes: 5 + rnd(30) * 5 } : { kind: 'now' },
        startId,
        doneIds,
      });

      const choices: Record<string, Choice> = {};
      for (let step = 0; step < 4; step++) {
        const plan = planReplan({ ...ask, choices: { ...choices } });
        if (!plan) break;
        const say = (what: string) => broken.push(`run ${run}, ${what}: ${lines.join(' | ')}`);
        if (plan.rows.some((r) => r.fate === 'held' && r.after !== r.before)) say('a booking moved');
        if (plan.blocker?.startsWith('This would move')) say('blocked by its own plan');
        if (plan.blocker === null) {
          const applied = applyOps(itinerary, plan.ops, EXACT).itinerary;
          if (JSON.stringify(applied.days) !== JSON.stringify(plan.itinerary.days)) say('not as shown');
          const spansOf = (day: Itinerary['days'][number]) => {
            const starts = timelineStarts(day.activities);
            return day.activities.map((a, i) => ({ a, s: starts[i]!, e: starts[i]! + a.durationMinutes }));
          };
          const now = spansOf(applied.days[0]!);
          for (const fixed of now.filter((x) => x.a.bookingRequired || x.a.isLocked)) {
            const clash = now.find(
              (o) =>
                !o.a.bookingRequired &&
                !o.a.isLocked &&
                !doneIds.has(o.a.id) &&
                stops.findIndex((x) => x.id === o.a.id) >= stops.findIndex((x) => x.id === startId) &&
                choices[o.a.id] !== 'keep' &&
                o.s < fixed.e &&
                fixed.s < o.e,
            );
            if (clash) say(`${clash.a.id} runs into ${fixed.a.id}`);
          }
          const kept = new Set(applied.days.flatMap((d) => d.activities.map((a) => a.id)));
          const lost = stops.find((a) => !kept.has(a.id) && choices[a.id] !== 'skip');
          if (lost) say(`${lost.id} vanished`);
        }
        const issue = plan.issues[rnd(Math.max(1, plan.issues.length))];
        if (!issue) break;
        choices[issue.activityId] = issue.options[rnd(issue.options.length)]!;
      }
    }
    expect(broken.slice(0, 3)).toEqual([]);
  });
});

describe('done for today', () => {
  const wrap = (over: Partial<Parameters<typeof planWrapUp>[0]> = {}) =>
    planWrapUp({
      itinerary: sampleItinerary(),
      dayNumber: 1,
      ids: new Set(['lunch', 'uffizi']),
      bookedIds: new Set(),
      ...over,
    })!;

  /** Day 2 with these stops: id, time, minutes. */
  const nextDay = (...stops: Array<[id: string, time: string, minutes: number]>) =>
    withStops(2, () =>
      stops.map(([id, time, durationMinutes]) =>
        sampleActivity({ id, time, title: id, type: 'culture', durationMinutes }),
      ),
    );

  it('moves the rest to the next day in one go, without disturbing it', () => {
    const result = wrap();
    expect(result.toDayNumber).toBe(2);
    expect(result.itinerary.days[0]!.activities.map((a) => a.id)).toEqual(['duomo']);
    const tomorrow = timesOf(result.itinerary, 2);
    expect(tomorrow).toHaveLength(4);
    expect(tomorrow).toContain('boboli 10:00');
    expect(tomorrow).toContain('gelato 13:00');
    expect(applyOps(sampleItinerary(), result.ops, EXACT).itinerary.days).toEqual(result.itinerary.days);
  });

  it('says when the moved stops will be, and what has to make way for them', () => {
    expect(Object.keys(wrap().arrivals).sort()).toEqual(['lunch', 'uffizi']);
    expect(wrap().nextDayShifts).toEqual([]);

    // the next day runs into the evening, so the lunch cannot simply go at the end of it
    const full = nextDay(['a', '09:00', 180], ['b', '13:00', 300], ['c', '18:15', 180]);
    const result = wrap({ itinerary: full, ids: new Set(['lunch']) });
    expect(result.arrivals.lunch).toBeDefined();
    // nothing changes on that day that the traveler is not told about
    const before = timesOf(full, 2);
    const moved = timesOf(result.itinerary, 2).filter((t) => !before.includes(t) && !t.startsWith('lunch'));
    expect(moved.length).toBeGreaterThan(0);
    expect(result.nextDayShifts.map((c) => `${c.activityId} ${c.after}`)).toEqual(moved);
  });

  it('leaves what the next day has no room for on today', () => {
    const full = nextDay(['a', '09:00', 180], ['b', '13:00', 300], ['c', '18:15', 210]);
    const result = wrap({ itinerary: full, ids: new Set(['lunch', 'uffizi']) });
    // It used to go to half past midnight.
    expect(result.arrivals).toEqual({});
    expect(result.itinerary.days).toEqual(full.days);
    expect(result.nextDayShifts).toEqual([]);
  });

  it('does not make room by pushing a stop into a booking on the next day', () => {
    const itinerary = nextDay(
      ['a', '09:00', 270],
      ['b', '14:15', 90],
      ['c', '16:00', 120],
      ['d', '18:15', 195],
    );
    itinerary.days[1]!.activities[2]!.bookingRequired = true;
    const result = wrap({ itinerary, ids: new Set(['uffizi']) });
    expect(result.arrivals).toEqual({});
    expect(result.nextDayShifts).toEqual([]);
  });

  it('does not turn a night out into breakfast', () => {
    const itinerary = withStops(1, (list) => [
      ...list,
      sampleActivity({ id: 'bar', time: '22:00', title: 'Bar', type: 'nightlife', durationMinutes: 90 }),
    ]);
    itinerary.days[1] = nextDay(['a', '11:00', 120], ['b', '14:00', 240], ['c', '18:30', 210]).days[1]!;
    expect(wrap({ itinerary, ids: new Set(['bar']) }).arrivals).toEqual({});
  });

  it('gives a moved stop its usual hour when the next day has it free', () => {
    const itinerary = patched(2, 'gelato', { time: '17:00' });
    const result = wrap({ itinerary, ids: new Set(['lunch']) });
    expect(timesOf(result.itinerary, 2)).toEqual(['boboli 10:00', 'lunch 12:30', 'gelato 17:00']);
  });

  it('lists a moved stop after what the next day already has before it', () => {
    const itinerary = nextDay(['checkout', '08:00', 30], ['gelato', '13:00', 45]);
    itinerary.days[1]!.activities[0]!.isLocked = true;
    const result = wrap({ itinerary, ids: new Set(['duomo']) });
    expect(timesOf(result.itinerary, 2)).toEqual(['checkout 08:00', 'duomo 09:00', 'gelato 13:00']);
  });

  it('keeps a stop after midnight at the end of the next night, not at the start of its morning', () => {
    const itinerary = withStops(1, (list) => [
      ...list,
      sampleActivity({ id: 'dinner', time: '21:00', title: 'Dinner', type: 'food', durationMinutes: 150 }),
      sampleActivity({ id: 'bar', time: '00:30', title: 'Bar', type: 'nightlife' }),
    ]);
    const result = wrap({ itinerary, ids: new Set(['bar']) });
    expect(timesOf(result.itinerary, 2)).toEqual(['boboli 10:00', 'gelato 13:00', 'bar 00:30']);
  });

  it('leaves booked and locked stops where they are', () => {
    for (const held of [
      { bookedIds: new Set(['uffizi']) },
      { itinerary: patched(1, 'uffizi', { isLocked: true }) },
    ]) {
      expect(timesOf(wrap(held).itinerary)).toEqual(['duomo 09:00', 'uffizi 14:30']);
    }
    // One that needs a booking nobody has made is held by nothing.
    const toBook = wrap({ itinerary: patched(1, 'uffizi', { bookingRequired: true }) });
    expect(timesOf(toBook.itinerary)).toEqual(['duomo 09:00']);
  });

  it('removes them on the last day, and only the ones chosen', () => {
    const result = wrap({ dayNumber: 2, ids: new Set(['gelato']) });
    expect(result.toDayNumber).toBeUndefined();
    expect(timesOf(result.itinerary, 2)).toEqual(['boboli 10:00']);
  });
});
