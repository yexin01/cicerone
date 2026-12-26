import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyOps, diffItineraries } from '../../../../shared/engine/ops.ts';
import { validateItinerary } from '../../../../shared/engine/validate.ts';
import type {
  Activity,
  ActivityWarning,
  Itinerary,
  OpeningHours,
  TravelPreferences,
} from '../../../../shared/schemas.ts';
import { sampleActivity, sampleItinerary, transportOptions } from '../../../test/msw/fixtures.ts';
import { warningCounts } from '../../../lib/trip/labels.ts';
import { clockRange, daySpans } from './clock.ts';
import { dayStats } from './dayStats.ts';
import { describeTarget, stopDrop } from './drag.ts';
import { addStopOp, clearDay, copyOf, moveStep } from './edits.ts';
import { durationChoices, parseAmount } from './input.ts';
import { previewMarks, previewedDays } from './preview.ts';
import { relativeTime } from './relativeTime.ts';
import { cardFix, rankWarnings } from './warnings.ts';
import { bestDayFor, dayWithIdea, ideaActivity, savedIdeas } from './wishlist.ts';

afterEach(() => vi.useRealTimers());

const trip = () => sampleItinerary();
const day1 = (t: Itinerary = trip()) => t.days[0]!;

describe('times', () => {
  it('keeps stored order and marks the small hours as the next day', () => {
    const spans = daySpans([
      sampleActivity({ id: 'a', time: '20:00', title: 'Dinner', type: 'food', durationMinutes: 120 }),
      sampleActivity({ id: 'b', time: '23:30', title: 'Bar', type: 'nightlife', durationMinutes: 90 }),
      sampleActivity({ id: 'c', time: '01:00', title: 'Walk home', type: 'leisure' }),
    ]);
    const [dinner, bar, walk] = spans.map((s) => clockRange(s!));
    expect(dinner).toMatchObject({ from: '20:00', to: '22:00', endsNextDay: false });
    expect(bar).toMatchObject({ from: '23:30', to: '01:00', startsNextDay: false, endsNextDay: true });
    expect(walk).toMatchObject({ from: '01:00', to: '02:00', startsNextDay: true });
  });

  it('counts a day out across midnight', () => {
    const day = {
      ...day1(),
      activities: [
        sampleActivity({ id: 'a', time: '22:00', title: 'Bar', type: 'nightlife', durationMinutes: 60 }),
        sampleActivity({ id: 'b', time: '00:30', title: 'Club', type: 'nightlife', durationMinutes: 60 }),
      ],
    };
    expect(dayStats(day)).toMatchObject({ outFrom: '22:00', outUntil: '01:30', minutesOut: 210 });
  });

  it('counts what there is to check on a day as the trip header does', () => {
    const late = { code: 'overlap' as const, severity: 'error' as const, message: 'It starts too early.' };
    const warnings: ActivityWarning[] = [
      late,
      { ...late, code: 'locked_conflict' },
      { code: 'closed', severity: 'error', message: 'It is closed then.' },
      { code: 'hours_unknown', severity: 'info', message: 'Its hours are unknown.' },
    ];
    const activities = [sampleActivity({ id: 'a', time: '10:00', title: 'A', type: 'food', warnings })];
    const { attention } = warningCounts({ trip: [], byActivity: { a: warnings }, score: 0, count: 4 });
    expect(attention).toBe(2);
    expect(dayStats({ ...day1(), activities }).attention).toBe(attention);
  });

  it('says how long ago something was checked, never in the future', () => {
    const now = new Date('2026-05-04T12:00:00Z');
    expect(relativeTime('2026-05-04T11:59:40Z', now)).toBe('just now');
    expect(relativeTime('2026-05-04T09:00:00Z', now)).toBe('3 hours ago');
    expect(relativeTime('2026-05-03T12:00:00Z', now)).toBe('yesterday');
    expect(relativeTime('2026-05-04T12:05:00Z', now)).toBe('just now');
    expect(relativeTime('not a date', now)).toBeNull();
    expect(relativeTime(undefined, now)).toBeNull();
  });
});

describe('typed amounts', () => {
  it.each([
    ['12', 12],
    ['12.50', 12.5],
    ['12,50', 12.5],
    ['1,200.50', 1200.5],
    ['1.200,50', 1200.5],
    ['1 200', 1200],
    ['€ 40', 40],
    ['40 EUR', 40],
    ['0', 0],
    ['', null],
    ['   ', null],
  ])('reads %j', (input, expected) => {
    expect(parseAmount(input)).toBe(expected);
  });

  it.each(['-5', 'abc', '12abc', '1e9', '12.345.6', '€', 'Infinity', '99999999999'])(
    'refuses %j',
    (input) => {
      expect(parseAmount(input)).toBeUndefined();
    },
  );

  it('keeps an unusual length on offer', () => {
    expect(durationChoices(50)).toContain(50);
    expect(durationChoices(60).filter((m) => m === 60)).toHaveLength(1);
  });
});

describe('edits', () => {
  it('moves a stop one step, but never a locked one or past the ends', () => {
    const day = day1();
    expect(moveStep(day, 'duomo', -1)).toBeNull();
    expect(moveStep(day, 'uffizi', 1)).toBeNull();
    expect(moveStep(day, 'lunch', 1)).toMatchObject({
      position: 3,
      count: 3,
      ops: [{ op: 'reorder_day', activityIds: ['duomo', 'uffizi', 'lunch'] }],
    });
    day.activities[1]!.isLocked = true;
    expect(moveStep(day, 'lunch', 1)).toBeNull();
  });

  it('copies a stop without what belongs to the first visit', () => {
    const copy = copyOf(
      sampleActivity({
        id: 'a',
        time: '09:00',
        title: 'Duomo',
        type: 'culture',
        isLocked: true,
        actualCost: 30,
        place: { provider: 'osm', id: 'osm:way/1' },
        verification: 'ambiguous',
      }),
    );
    expect(copy).not.toHaveProperty('time');
    expect(copy).not.toHaveProperty('isLocked');
    expect(copy).not.toHaveProperty('actualCost');
    // Adding with a place would claim it is verified.
    expect(copy).not.toHaveProperty('place');
  });

  it('adds after a given stop, at a given position, or where it fits', () => {
    const [t, day] = [trip(), day1()];
    const draft = { title: 'Coffee', type: 'food' as const, durationMinutes: 30 };
    expect(addStopOp(t, day, draft, { afterId: 'duomo' })).toMatchObject({ afterActivityId: 'duomo' });
    expect(addStopOp(t, day, draft, { index: 3 })).toMatchObject({ index: 3 });
    expect(addStopOp(t, day, { ...draft, time: '11:00' })).toMatchObject({ index: 1 });
  });

  it('puts a stop with a time where that time belongs, whichever "+" was pressed', () => {
    const t = trip();
    const concert = { title: 'Concert', type: 'nightlife' as const, durationMinutes: 90 };
    const add = (time: string, afterId: string) =>
      applyOps(t, [addStopOp(t, day1(t), { ...concert, time }, { afterId })], {
        newId: () => 'concert',
      }).itinerary.days[0]!.activities.map((a) => `${a.id}@${a.time}`);
    // Duomo 09:00, lunch 12:30, Uffizi 14:30: an evening stop must not push lunch into the night.
    expect(add('19:00', 'duomo')).toEqual(['duomo@09:00', 'lunch@12:30', 'uffizi@14:30', 'concert@19:00']);
    expect(add('00:30', 'uffizi')).toEqual(['duomo@09:00', 'lunch@12:30', 'uffizi@14:30', 'concert@00:30']);
    // In the gap it was meant for, the gap decides.
    expect(addStopOp(t, day1(t), { ...concert, time: '11:00' }, { afterId: 'duomo' })).toMatchObject({
      afterActivityId: 'duomo',
    });
  });

  it('clears a day except what was pinned down', () => {
    const day = day1();
    day.activities[0]!.isLocked = true;
    day.activities[2]!.isMandatory = true;
    expect(clearDay(day)).toEqual({ ops: [{ op: 'remove_activity', activityId: 'lunch' }], kept: 2 });
  });

  it('takes the words about a plan away with it', () => {
    const t = trip();
    t.days[0] = { ...day1(t), title: 'Around the Duomo', summary: 'A day built around the Duomo.' };
    const { itinerary } = applyOps(t, clearDay(t.days[0]).ops);
    expect(itinerary.days[0]).toEqual({ dayNumber: 1, date: t.days[0].date, activities: [] });
    expect(clearDay(itinerary.days[0]!)).toEqual({ ops: [], kept: 0 });
  });
});

describe('drop targets', () => {
  it('turns a gap into a position in the new list', () => {
    const t = trip();
    // Gap 2 is between lunch and uffizi; taking duomo out shifts it to position 1.
    expect(stopDrop(t, 'duomo', { kind: 'slot', dayNumber: 1, index: 2 })).toMatchObject({
      toDayNumber: 1,
      toIndex: 1,
    });
    expect(stopDrop(t, 'uffizi', { kind: 'slot', dayNumber: 1, index: 0 })).toMatchObject({ toIndex: 0 });
    expect(stopDrop(t, 'duomo', { kind: 'slot', dayNumber: 2, index: 1 })).toMatchObject({
      toDayNumber: 2,
      toIndex: 1,
    });
  });

  it('does nothing when the stop would stay put', () => {
    const t = trip();
    expect(stopDrop(t, 'lunch', { kind: 'slot', dayNumber: 1, index: 1 })).toBeNull();
    expect(stopDrop(t, 'lunch', { kind: 'slot', dayNumber: 1, index: 2 })).toBeNull();
    expect(stopDrop(t, 'lunch', { kind: 'day', dayNumber: 1 })).toBeNull();
    expect(stopDrop(t, 'gone', { kind: 'slot', dayNumber: 1, index: 0 })).toBeNull();
    expect(stopDrop(t, 'lunch', { kind: 'slot', dayNumber: 9, index: 0 })).toBeNull();
  });

  it('describes a place in words', () => {
    const t = trip();
    expect(describeTarget(t, { kind: 'slot', dayNumber: 2, index: 1 })).toBe('day 2, before Gelateria');
    expect(describeTarget(t, { kind: 'slot', dayNumber: 2, index: 2 })).toBe('day 2, after Gelateria');
    expect(describeTarget(t, { kind: 'slot', dayNumber: 1, index: 1 }, 'lunch')).toBe(
      'day 1, where it is now',
    );
  });
});

describe('warnings', () => {
  const hours: OpeningHours = {
    // Mondays 11:00–18:00; 2026-05-04 is a Monday.
    periods: [{ open: { day: 1, hour: 11, minute: 0 }, close: { day: 1, hour: 18, minute: 0 } }],
  };
  const withPlace = (id: string) => {
    const t = trip();
    const activity = day1(t).activities.find((a) => a.id === id)!;
    activity.place = { provider: 'osm', id: `osm:${id}` };
    return t;
  };
  const warningsOf = (t: Itinerary, id: string, opening?: OpeningHours): ActivityWarning[] =>
    validateItinerary(t, opening ? { hoursByPlaceId: { [`osm:${id}`]: opening } } : {}).byActivity[id] ?? [];

  it('shows the most serious first and leaves out what the card says anyway', () => {
    const ranked = rankWarnings([
      { code: 'hours_unknown', severity: 'info', message: 'a' },
      { code: 'unverified_place', severity: 'warn', message: 'b' },
      { code: 'closed', severity: 'error', message: 'c' },
      { code: 'tight_connection', severity: 'warn', message: 'd' },
    ]);
    expect(ranked.map((w) => w.message)).toEqual(['c', 'd', 'a']);
  });

  it('says a sentence once when it arrives under two codes', () => {
    const t = trip();
    const [first, second] = day1(t).activities;
    second!.time = first!.time;
    second!.isLocked = true;
    const found = warningsOf(t, second!.id);
    expect(found.map((w) => w.code)).toEqual(expect.arrayContaining(['overlap', 'locked_conflict']));
    const messages = rankWarnings(found).map((w) => w.message);
    expect(new Set(messages).size).toBe(messages.length);
    expect(messages.length).toBeLessThan(found.length);
  });

  const fix = (
    t: Itinerary,
    activity: Activity,
    warning: ActivityWarning,
    more: { hours?: OpeningHours; preferences?: TravelPreferences; canPlan?: boolean } = {},
  ) => cardFix(activity, warning, { trip: t, preferences: {}, canPlan: true, ...more });

  it('moves a closed stop to when the place is open, and the fix works', () => {
    const t = withPlace('duomo');
    const warning = warningsOf(t, 'duomo', hours).find((w) => w.code === 'closed')!;
    expect(warning.severity).toBe('error');
    const found = fix(t, day1(t).activities[0]!, warning, { hours });
    expect(found).toMatchObject({ kind: 'apply', text: 'Move to 11:00, when it is open' });
    if (found?.kind !== 'apply') throw new Error('expected a fix');
    const fixed = applyOps(t, found.ops).itinerary;
    expect(warningsOf(fixed, 'duomo', hours).some((w) => w.code === 'closed')).toBe(false);
  });

  it('does not let the next edit pull that visit back in front of the closed door', () => {
    const t = withPlace('duomo');
    const walk = { id: 'walk', time: '08:00', title: 'Walk', type: 'nature', durationMinutes: 45 } as const;
    day1(t).activities.unshift(sampleActivity(walk));
    const activity = day1(t).activities[1]!;
    const warning = warningsOf(t, 'duomo', hours).find((w) => w.code === 'closed')!;
    const found = fix(t, activity, warning, { hours });
    if (found?.kind !== 'apply') throw new Error('expected a fix');
    const shorterWalk = {
      op: 'update_activity',
      activityId: 'walk',
      patch: { durationMinutes: 30 },
    } as const;
    const { itinerary } = applyOps(applyOps(t, found.ops).itinerary, [shorterWalk]);
    expect(day1(itinerary).activities[1]).toMatchObject({ id: 'duomo', time: '11:00' });
  });

  it('works from the message alone when no hours are at hand', () => {
    const t = trip();
    const warning: ActivityWarning = {
      code: 'closed',
      severity: 'error',
      message: '"Duomo" is closed at 09:00 on Monday; it opens at 10:15.',
    };
    const found = fix(t, day1(t).activities[0]!, warning);
    expect(found).toMatchObject({ kind: 'apply', text: 'Move to 10:15, when it is open' });
  });

  it('offers a swap when the place does not open in time, and nothing for a locked stop', () => {
    const t = trip();
    const activity = day1(t).activities[0]!;
    const warning: ActivityWarning = {
      code: 'closed',
      severity: 'error',
      message: '"Duomo" is closed on Monday.',
    };
    expect(fix(t, activity, warning)).toMatchObject({ kind: 'alternatives' });
    activity.isLocked = true;
    expect(fix(t, activity, warning)).toBeUndefined();
  });

  it('suggests alternatives for a place that is gone for good, unless it is a must-do', () => {
    const t = trip();
    const activity = day1(t).activities[0]!;
    const warning: ActivityWarning = {
      code: 'closed',
      severity: 'error',
      message: 'Duomo has closed permanently.',
    };
    expect(fix(t, activity, warning)).toMatchObject({ kind: 'alternatives' });
    activity.isMandatory = true;
    expect(fix(t, activity, warning)).toBeUndefined();
  });

  it('starts earlier when a visit runs past closing and there is room', () => {
    const t = withPlace('uffizi');
    const day = day1(t);
    day.activities[2]!.durationMinutes = 120;
    day.activities[2]!.time = '17:00';
    const warning = warningsOf(t, 'uffizi', hours).find((w) => w.code === 'closed')!;
    expect(warning.severity).toBe('warn');
    expect(fix(t, day.activities[2]!, warning, { hours })).toMatchObject({
      kind: 'apply',
      text: 'Start at 16:00 instead',
    });
  });

  it('shifts a tight connection later', () => {
    const t = trip();
    const day = day1(t);
    day.activities[0]!.durationMinutes = 200;
    const options = [
      { id: 'walk', mode: 'walk' as const, label: 'Walk', durationMinutes: 40, source: 'osrm' as const },
    ];
    day.activities[0]!.leg = { options, selectedOptionId: 'walk' };
    const warning = warningsOf(t, 'lunch').find((w) => w.code === 'tight_connection')!;
    expect(fix(t, day.activities[1]!, warning)).toMatchObject({
      kind: 'apply',
      text: 'Move to 13:00, after Duomo',
    });
  });

  it('does not send a stop out before the day starts to catch an opening time', () => {
    const t = withPlace('duomo');
    day1(t).activities[0]!.time = '11:00';
    const dawn: OpeningHours = {
      periods: [{ open: { day: 1, hour: 6, minute: 0 }, close: { day: 1, hour: 9, minute: 30 } }],
    };
    const warning = warningsOf(t, 'duomo', dawn).find((w) => w.code === 'closed')!;
    const early = { hours: dawn, preferences: { dayStart: '09:00' } };
    expect(fix(t, day1(t).activities[0]!, warning, early)).toMatchObject({ kind: 'alternatives' });
  });

  it('offers no shift that would quietly put the stop behind the next one', () => {
    const t = trip();
    const day = day1(t);
    day.activities[0]!.durationMinutes = 200;
    day.activities[0]!.leg = {
      options: [{ id: 'walk', mode: 'walk', label: 'Walk', durationMinutes: 40, source: 'osrm' }],
      selectedOptionId: 'walk',
    };
    day.activities[1]!.time = '10:00';
    day.activities[1]!.durationMinutes = 120;
    // 13:00, the first moment after the Duomo, is past the start of the next stop
    day.activities[2]!.time = '12:15';
    const warning = warningsOf(t, 'lunch').find((w) => w.severity !== 'info')!;
    // trading places says what it does
    expect(fix(t, day.activities[1]!, warning)).toMatchObject({
      text: 'Swap with Uffizi',
      alsoMoves: ['Uffizi to 12:35'],
    });
  });

  it('offers a faster way than a long walk', () => {
    const t = trip();
    const day = day1(t);
    day.activities[0]!.leg = { options: transportOptions(), selectedOptionId: 'walk' };
    const warning: ActivityWarning = { code: 'far_from_previous', severity: 'warn', message: 'far' };
    const found = fix(t, day.activities[1]!, warning);
    expect(found).toMatchObject({ kind: 'apply', text: 'Go by taxi, 6 min' });
    if (found?.kind !== 'apply') throw new Error('expected a fix');
    expect(found.ops[0]).toMatchObject({
      activityId: 'duomo',
      patch: { selectedTransportOptionId: 'drive' },
    });
    // the time saved does not pull the afternoon forward
    expect(applyOps(t, found.ops).itinerary.days[0]!.activities[2]!.time).toBe('14:30');
  });
});

describe('saved ideas', () => {
  const wishlist: Itinerary['wishlist'] = [
    {
      id: 'w1',
      content: 'https://blog.example/florence',
      type: 'url',
      source: { title: 'Eating in Florence', author: 'Ada' },
      places: [
        {
          name: 'Mercato Centrale',
          category: 'food',
          place: { provider: 'google', id: 'g1', name: 'Google name', address: 'Google address' },
          location: { lat: 43.7765, lng: 11.2531 },
        },
        { name: 'Uffizi' },
      ],
    },
    {
      id: 'w2',
      content: 'javascript:alert(1)',
      type: 'url',
      analysis: { possibleName: 'A bakery', summary: 'Good', tags: [] },
    },
  ];

  it('lists one idea per place, with a safe credit and no Google text', () => {
    const [market, , bakery] = savedIdeas(wishlist);
    expect(market).toMatchObject({
      name: 'Mercato Centrale',
      place: { provider: 'google', id: 'g1' },
      credit: { label: 'Eating in Florence, by Ada', url: 'https://blog.example/florence' },
    });
    expect(market).not.toHaveProperty('address');
    expect(ideaActivity(market!)).not.toHaveProperty('location');
    expect(bakery?.credit).toBeUndefined();
  });

  it('knows what is already planned and picks the nearest day, else the emptiest', () => {
    const [market, uffizi, bakery] = savedIdeas(wishlist);
    const t = trip();
    expect(dayWithIdea(t, uffizi!)).toBe(1);
    expect(dayWithIdea(t, market!)).toBeNull();
    expect(bestDayFor(t, market!)).toEqual({ dayNumber: 1, reason: 'near' });
    expect(bestDayFor(t, bakery!)).toEqual({ dayNumber: 2, reason: 'room' });
    expect(bestDayFor(sampleItinerary({ days: [] }), bakery!)).toBeNull();
  });

  it('does not add to a day that is over', () => {
    const [market] = savedIdeas(wishlist);
    vi.setSystemTime(new Date('2026-05-05T10:00:00Z'));
    expect(bestDayFor(trip(), market!)?.dayNumber).toBe(2);
    // With no day left, the trip is being written down after the fact.
    vi.setSystemTime(new Date('2026-06-01T10:00:00Z'));
    expect(bestDayFor(trip(), market!)?.dayNumber).toBe(1);
  });
});

describe('suggested changes', () => {
  it('marks what a suggestion adds, moves, re-times and removes', () => {
    const before = trip();
    const result = applyOps(before, [
      { op: 'remove_activity', activityId: 'lunch' },
      { op: 'move_activity', activityId: 'gelato', toDayNumber: 1, toIndex: 1 },
      {
        op: 'add_activity',
        dayNumber: 2,
        activityId: 'new',
        activity: { title: 'Market', type: 'food', durationMinutes: 30 },
      },
    ]);
    const diff = diffItineraries(before, result.itinerary);
    const { marks, ghosts, changedDays } = previewMarks(before, result.itinerary, diff);
    expect(marks.gelato?.[0]).toMatchObject({ kind: 'moved', label: 'Moved from day 2' });
    expect(marks.new?.[0]).toMatchObject({ kind: 'added' });
    expect(ghosts[1]).toEqual([{ activity: day1(before).activities[1], after: 'duomo' }]);
    expect(changedDays).toEqual([1, 2]);
  });

  it('keeps showing the stops of a day that would go', () => {
    const before = trip();
    const { itinerary } = applyOps(before, [{ op: 'update_trip', patch: { durationDays: 1 } }]);
    const days = previewedDays(before, itinerary);
    expect(days.map((day) => [day.dayNumber, day.activities.length])).toEqual([
      [1, itinerary.days[0]!.activities.length],
      [2, 0],
    ]);
    const { ghosts, changedDays } = previewMarks(before, itinerary, diffItineraries(before, itinerary));
    expect(ghosts[2]?.map((ghost) => ghost.activity.id)).toEqual(before.days[1]!.activities.map((a) => a.id));
    expect(changedDays).toEqual([2]);
  });
});
