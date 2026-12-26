// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { applyOps } from '../../../shared/engine/ops.ts';
import { addDays, diffDays, formatTime, parseTime } from '../../../shared/engine/time.ts';
import { validateItinerary } from '../../../shared/engine/validate.ts';
import type { Activity, ActivityWarning, Itinerary, OpeningHours } from '../../../shared/schemas.ts';
import { random } from '../../../shared/__fixtures__/builders.ts';
import { sampleActivity, sampleItinerary } from '../../test/msw/fixtures.ts';
import { fixesFor, type Fix, type FixContext } from './fixes.ts';
import { locate, withEstimatedLegs } from './safeChange.ts';

type Patch = Record<string, unknown>;

/** The sample trip with some stops changed. */
function trip(patches: Record<string, Patch> = {}, overrides: Partial<Itinerary> = {}): Itinerary {
  const base = sampleItinerary(overrides);
  return {
    ...base,
    days: base.days.map((day) => ({
      ...day,
      activities: day.activities.map((a) => ({ ...a, ...patches[a.id] })),
    })),
  };
}

const context = (itinerary: Itinerary, extra: Partial<FixContext> = {}): FixContext => ({
  trip: itinerary,
  preferences: {},
  canPlan: true,
  ...extra,
});

const warningsOf = (itinerary: Itinerary, id: string, hours?: Record<string, OpeningHours>) =>
  validateItinerary(itinerary, hours ? { hoursByPlaceId: hours } : {}).byActivity[id] ?? [];

function fixes(itinerary: Itinerary, id: string, warning: ActivityWarning, extra: Partial<FixContext> = {}) {
  return fixesFor({ warning, activityId: id }, context(itinerary, extra));
}

const changes = (list: Fix[]) => list.filter((f) => f.kind === 'apply');

const after = (itinerary: Itinerary, fix: Extract<Fix, { kind: 'apply' }>) =>
  applyOps(itinerary, fix.ops).itinerary;

const times = (itinerary: Itinerary) =>
  Object.fromEntries(itinerary.days.flatMap((d) => d.activities).map((a) => [a.id, a.time]));

/** Open 10:00 to 18:00 every day. */
const tenToSix: OpeningHours = {
  periods: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
    open: { day, hour: 10, minute: 0 },
    close: { day, hour: 18, minute: 0 },
  })),
};
const place = { provider: 'osm' as const, id: 'osm:node/7' };

describe('overlapping stops', () => {
  const overlapping = () => trip({ lunch: { time: '09:30' } });

  it('offers changes that each really remove the overlap', () => {
    const before = overlapping();
    const warning = warningsOf(before, 'lunch').find((w) => w.code === 'overlap')!;
    const offered = changes(fixes(before, 'lunch', warning));
    expect(offered.length).toBeGreaterThan(0);
    for (const fix of offered) {
      const next = after(before, fix);
      expect(warningsOf(next, 'lunch').map((w) => w.code)).not.toContain('overlap');
    }
    // the first way out moves the stop itself to when the traveler can get there
    const [first] = offered[0]?.ops ?? [];
    expect(first).toMatchObject({ op: 'update_activity', activityId: 'lunch' });
    expect(times(after(before, offered[0]!)).lunch).toMatch(/^10:/);
    expect(offered[0]?.text).toMatch(/after Duomo/);
    // the afternoon keeps its time instead of sliding up behind the moved lunch
    expect(times(after(before, offered[0]!)).uffizi).toBe('14:30');
  });

  it('never moves a locked stop, and moves what is in its way instead', () => {
    const before = trip({ lunch: { time: '09:30', isLocked: true } });
    const warning = warningsOf(before, 'lunch').find((w) => w.severity !== 'info')!;
    for (const fix of changes(fixes(before, 'lunch', warning))) {
      const next = after(before, fix);
      expect(times(next).lunch).toBe('09:30');
    }
    expect(changes(fixes(before, 'lunch', warning)).length).toBeGreaterThan(0);
  });

  it('moves a visit out of the way of blocked time rather than cutting it to a glance', () => {
    const call = (time: string) =>
      trip({ uffizi: { type: 'blocked', title: 'Work call', time, isLocked: false } });
    const offered = (before: Itinerary) => {
      const warning = warningsOf(before, 'uffizi').find((w) => w.code === 'overlap')!;
      return changes(fixes(before, 'uffizi', warning)).map((f) => f.text);
    };
    // Lunch from 12:30 to 13:30, and the call half an hour into it.
    expect(offered(call('13:00'))).toEqual([
      'Start Trattoria Mario at 11:45',
      'Move Trattoria Mario to 14:15',
    ]);
  });

  it('never sends a stop out before the day starts to make room', () => {
    // No train to catch, so only the hour the day starts holds the first visit back.
    const { logistics } = sampleItinerary();
    const before = trip(
      { duomo: { durationMinutes: 105 }, lunch: { time: '09:10' } },
      { logistics: { ...logistics, arrival: { ...logistics.arrival, time: '' } } },
    );
    const warning = warningsOf(before, 'lunch').find((w) => w.code === 'overlap')!;
    const offered = (dayStart?: string) =>
      fixes(before, 'lunch', warning, { preferences: dayStart ? { dayStart } : {} }).map((f) => f.text);
    // Making room by starting the first visit earlier would mean 07:10.
    expect(offered('07:00')).toContain('Start Duomo at 07:10');
    expect(offered()).not.toContain('Start Duomo at 07:10');
    expect(offered('09:00')).not.toContain('Start Duomo at 07:10');
  });

  it('offers nothing that lands elsewhere than it says, or throws the day far back', () => {
    // A long first visit runs into a locked lunch: moving the visit behind it would drag the day.
    const before = trip({ duomo: { durationMinutes: 240 }, lunch: { time: '11:00', isLocked: true } });
    const warning = warningsOf(before, 'lunch').find((w) => w.code === 'overlap')!;
    const offered = changes(fixes(before, 'lunch', warning));
    expect(offered.length).toBeGreaterThan(0);
    for (const fix of offered) {
      const next = times(after(before, fix));
      for (const op of fix.ops) {
        if (op.op === 'update_activity' && op.patch.time) expect(next[op.activityId]).toBe(op.patch.time);
      }
      expect(next.uffizi! <= '15:30').toBe(true);
    }
  });

  it('does not move a stop to a time when the place is closed', () => {
    const before = trip({ lunch: { time: '09:30', place } });
    const warning = warningsOf(before, 'lunch').find((w) => w.code === 'overlap')!;
    /** Shut from 10:00 on, so there is no later slot after the Duomo. */
    const mornings: OpeningHours = {
      periods: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
        open: { day, hour: 9, minute: 0 },
        close: { day, hour: 10, minute: 30 },
      })),
    };
    const offered = changes(fixes(before, 'lunch', warning, { hours: { [place.id]: mornings } }));
    for (const fix of offered) {
      expect(times(after(before, fix)).lunch).toBe('09:30');
    }
  });

  it('offers nothing that changes anything when both stops are locked', () => {
    const before = trip({ duomo: { isLocked: true }, lunch: { time: '09:30', isLocked: true } });
    const warning = warningsOf(before, 'lunch').find((w) => w.severity !== 'info')!;
    expect(changes(fixes(before, 'lunch', warning))).toEqual([]);
  });
});

describe('closed at the planned time', () => {
  const closed = () => trip({ duomo: { place } });
  const hours = { [place.id]: tenToSix };

  it('moves the visit into the opening hours', () => {
    const before = closed();
    const warning = warningsOf(before, 'duomo', hours).find((w) => w.code === 'closed')!;
    const offered = changes(fixes(before, 'duomo', warning, { hours }));
    expect(offered[0]?.text).toBe('Move to 10:00, when it is open');
    expect(offered[0]?.ops[0]).toEqual({
      op: 'update_activity',
      activityId: 'duomo',
      patch: { time: '10:00', timeChosen: true },
    });
    const next = after(before, offered[0]!);
    expect(warningsOf(next, 'duomo', hours).map((w) => w.code)).not.toContain('closed');
    // nothing else is pulled earlier to close the gaps
    expect(times(next)).toEqual({ ...times(before), duomo: '10:00' });
    expect(offered[0]?.alsoMoves).toEqual([]);
  });

  it('offers the smallest change first: an hour earlier rather than the morning', () => {
    const late = trip({ uffizi: { place, time: '17:00', durationMinutes: 120 } });
    const [warning] = warningsOf(late, 'uffizi', hours).filter((w) => w.code === 'closed');
    const offered = (extra: Partial<FixContext> = {}) =>
      changes(fixes(late, 'uffizi', warning!, { hours, ...extra })).map((f) => f.text);
    expect(offered()).toEqual(['Start at 16:00 instead', 'Shorten to 1 h, until it closes']);
    expect(offered({ most: 1 })).toEqual(['Start at 16:00 instead']);
    // closed by then altogether: the last visit that still fits
    const evening = trip({ uffizi: { place, time: '19:00', durationMinutes: 60 } });
    const [shut] = warningsOf(evening, 'uffizi', hours).filter((w) => w.code === 'closed');
    expect(changes(fixes(evening, 'uffizi', shut!, { hours }))[0]?.text).toBe('Start at 17:00 instead');
  });

  it('goes by the stated opening time when the hours are not at hand', () => {
    const warning: ActivityWarning = {
      code: 'closed',
      severity: 'error',
      message: 'Closed at 09:00: it opens at 10:30.',
    };
    const offered = changes(fixes(closed(), 'duomo', warning));
    expect(offered).toHaveLength(1);
    expect(times(after(closed(), offered[0]!))).toEqual({ ...times(closed()), duomo: '10:30' });
  });

  it('goes to another day that is open, but not to one that is over', () => {
    // Boboli is planned for Tuesday, May 5; Monday was yesterday or is still to come.
    const before = trip({ boboli: { place } });
    const notTuesdays = { periods: tenToSix.periods.filter((p) => p.open.day !== 2) };
    const elsewhere = { [place.id]: notTuesdays };
    const warning = warningsOf(before, 'boboli', elsewhere).find((w) => w.code === 'closed')!;
    const offered = (date: string) =>
      changes(fixes(before, 'boboli', warning, { hours: elsewhere, moment: { date, time: '08:00' } })).map(
        (f) => f.text,
      );
    expect(offered('2026-05-01')).toEqual(['Move to day 1, when it is open']);
    expect(offered('2026-05-05')).toEqual([]);
  });

  it('finds the day a place opens, whichever of the week it is, also on a trip of a month', () => {
    const [first] = sampleItinerary().days;
    const date = (i: number) => addDays('2026-05-04', i);
    const days = Array.from({ length: 30 }, (_, i) => ({ ...first!, date: date(i), dayNumber: i + 1 }));
    for (const from of [0, 14, 29]) {
      for (let weekday = 0; weekday < 7; weekday++) {
        // open for four hours on one day of the week
        const openThen: OpeningHours = {
          periods: [
            { open: { day: weekday, hour: 10, minute: 0 }, close: { day: weekday, hour: 14, minute: 0 } },
          ],
        };
        const open = (i: number) => new Date(`${date(i)}T12:00:00Z`).getUTCDay() === weekday;
        const visit = sampleActivity({ id: 'visit', title: 'Visit', time: '11:00', type: 'culture', place });
        const before = sampleItinerary({
          days: days.map((day, i) => ({ ...day, activities: i === from ? [visit] : [] })),
        });
        const warning = warningsOf(before, 'visit', { [place.id]: openThen }).find(
          (w) => w.code === 'closed',
        );
        expect(warning === undefined).toBe(open(from));
        if (!warning) continue;
        const offered = changes(fixes(before, 'visit', warning, { hours: { [place.id]: openThen } }));
        const nearest = days
          .flatMap((d, i) => (open(i) ? [d.dayNumber] : []))
          .sort((a, b) => Math.abs(a - from - 1) - Math.abs(b - from - 1))[0];
        expect(offered[0]?.text).toContain(`Move to day ${nearest}`);
      }
    }
  });

  it('can always take out a place that has closed for good, unless it is locked', () => {
    const warning: ActivityWarning = {
      code: 'closed',
      severity: 'error',
      message: 'This place is closed permanently.',
    };
    expect(fixes(closed(), 'duomo', warning).map((f) => f.text)).toEqual([
      'Find an alternative',
      'Remove from the day',
    ]);
    expect(changes(fixes(closed(), 'duomo', warning, { canPlan: false }))[0]?.ops).toEqual([
      { op: 'remove_activity', activityId: 'duomo' },
    ]);
    const locked = trip({ duomo: { isLocked: true } });
    expect(changes(fixes(locked, 'duomo', warning))).toEqual([]);
  });
});

describe('on the day itself', () => {
  const texts = (
    itinerary: Itinerary,
    id: string,
    code: string,
    time: string,
    extra: Partial<FixContext> = {},
  ) => {
    const warning = warningsOf(itinerary, id, extra.hours).find((w) => w.code === code)!;
    const moment = { date: '2026-05-04', time };
    return changes(fixes(itinerary, id, warning, { ...extra, moment })).map((f) => f.text);
  };

  it('sends a visit to a later hour or a later day, not to an hour that is over', () => {
    // The Duomo is planned for 09:00 and opens at 10:00.
    const before = trip({ duomo: { place } });
    const offered = (time: string) =>
      texts(before, 'duomo', 'closed', time, { hours: { [place.id]: tenToSix }, most: 1 });
    expect(offered('09:10')).toEqual(['Move to 10:00, when it is open']);
    expect(offered('16:30')).toEqual(['Move to day 2, when it is open']);
  });

  it('does not end or start a stop in the past', () => {
    // Lunch from 12:30 to 13:30 and the Uffizi from 13:00.
    const before = trip({ uffizi: { time: '13:00' } });
    expect(texts(before, 'uffizi', 'overlap', '09:00', { most: 9 })).toEqual(
      expect.arrayContaining([expect.stringMatching(/^(End|Start) Trattoria Mario at/)]),
    );
    const offered = texts(before, 'uffizi', 'overlap', '13:05', { most: 9 });
    expect(offered[0]).toMatch(/^Move to 13:\d\d, after Trattoria Mario$/);
    expect(offered.join()).not.toMatch(/(End|Start|Swap with) Trattoria Mario/);
  });

  it('leaves a stop alone once it is over', () => {
    const before = trip({ uffizi: { time: '13:00' } });
    expect(texts(before, 'uffizi', 'overlap', '19:00', { most: 9 })).toEqual(['Move to day 2']);
  });
});

describe('outside the day', () => {
  it('moves a visit that starts before the day does', () => {
    const preferences = { dayStart: '09:00' };
    const before = trip({ boboli: { time: '06:00' } });
    const warning = validateItinerary(before, { preferences }).byActivity.boboli!.find(
      (w) => w.code === 'outside_day_window',
    )!;
    const offered = changes(fixes(before, 'boboli', warning, { preferences }));
    expect(offered[0]?.text).toBe('Move to 09:00');
    for (const fix of offered) {
      const left = validateItinerary(after(before, fix), { preferences }).byActivity.boboli ?? [];
      expect(left.map((w) => w.code)).not.toContain('outside_day_window');
    }
  });
});

describe('on random days', () => {
  const next = random(7);
  const upTo = (n: number) => Math.floor(next() * n);
  const pick = <T>(...list: T[]) => list[upTo(list.length)]!;
  const pinned = (a: Activity) => a.isLocked || ['blocked', 'logistics', 'transport'].includes(a.type);
  const dates = ['2026-05-04', '2026-05-05', '2026-05-06'];

  const randomTrip = () => {
    let count = 0;
    return sampleItinerary({
      days: dates.map((date, i) => {
        let clock = pick(480, 540, 600);
        const activities = Array.from({ length: upTo(7) }, () => {
          const durationMinutes = pick(30, 45, 60, 90, 120, 180);
          const time = formatTime(Math.min(clock, 1439));
          clock += durationMinutes + pick(-60, -30, 0, 0, 10, 20, 45, 90);
          return sampleActivity({
            id: `s${++count}`,
            title: `Stop ${count}.`,
            time,
            durationMinutes,
            type: pick('culture', 'nature', 'food', 'shopping', 'nightlife', 'blocked', 'logistics'),
            isLocked: upTo(8) === 0,
            timeChosen: upTo(8) === 0,
            place: { provider: 'osm', id: `p${count}` },
            coordinates: { lat: 43.75 + upTo(40) / 1000, lng: 11.23 + upTo(40) / 1000 },
          });
        });
        return { date, dayNumber: i + 1, title: '', activities };
      }),
    });
  };

  it('does what it says, without a new problem, a word too few or a step into the past', () => {
    let tried = 0;
    for (let run = 0; run < 200; run++) {
      const before = randomTrip();
      const hours = Object.fromEntries(
        before.days.flatMap((d) => d.activities).flatMap((a) => (upTo(2) ? [[a.place!.id, tenToSix]] : [])),
      );
      const moment = { date: pick(...dates), time: pick('08:00', '11:30', '16:00') };
      const problems = (t: Itinerary) =>
        Object.entries(
          validateItinerary(withEstimatedLegs(t, {}), { hoursByPlaceId: hours }).byActivity,
        ).flatMap(([id, list]) =>
          list.filter((w) => w.severity !== 'info').map((w) => `${id} ${w.code} ${w.severity}`),
        );
      const known = problems(before);
      const together = context(before, { hours, moment });
      const { byActivity } = validateItinerary(before, { hoursByPlaceId: hours, now: moment });
      for (const [id, list] of Object.entries(byActivity)) {
        for (const warning of list.filter((w) => w.severity !== 'info')) {
          const found = fixes(before, id, warning, { hours, moment });
          // what is remembered from one finding to the next changes no answer
          expect(fixesFor({ warning, activityId: id }, together)).toEqual(found);
          for (const fix of changes(found)) {
            tried++;
            const { itinerary: result, errors } = applyOps(before, fix.ops);
            const said = `${JSON.stringify(before.days)} at ${moment.date} ${moment.time}: ${fix.text}`;
            expect(errors, said).toEqual([]);
            const left = problems(result);
            expect(
              left.filter((key) => !known.includes(key)),
              said,
            ).toEqual([]);
            expect(left, said).not.toContain(`${id} ${warning.code} ${warning.severity}`);

            for (const day of before.days) {
              for (const was of day.activities) {
                const is = locate(result, was.id)!;
                const moved = is.activity.time !== was.time || is.day.dayNumber !== day.dayNumber;
                const longer = is.activity.durationMinutes - was.durationMinutes;
                if (!moved && longer === 0) continue;
                expect(pinned(was), said).toBe(false);
                const passed = diffDays(is.day.date, moment.date) * 1440 + parseTime(moment.time);
                expect(moved ? is.start : is.end, said).toBeGreaterThanOrEqual(passed);
                // whatever else moves is named, with its new time
                if (moved && was.id !== id) {
                  const named = fix.text.includes(was.title) && fix.text.includes(is.activity.time);
                  expect(named || fix.alsoMoves.includes(`${was.title} to ${is.activity.time}`), said).toBe(
                    true,
                  );
                }
              }
            }
            const own = locate(result, id)!;
            const [, time] = /^(?:Move to|Start at) (\d\d:\d\d)/.exec(fix.text) ?? [];
            if (time) expect(own.activity.time, said).toBe(time);
            const [, day] = /^Move to day (\d)/.exec(fix.text) ?? [];
            if (day) expect(own.day.dayNumber, said).toBe(Number(day));
          }
        }
      }
    }
    expect(tried).toBeGreaterThan(100);
  });
});

describe('a long walk', () => {
  const walking = () =>
    trip({
      duomo: {
        leg: {
          selectedOptionId: 'walk',
          options: [
            { id: 'walk', mode: 'walk', label: 'Walk', durationMinutes: 55, source: 'osrm' },
            { id: 'transit', mode: 'transit', label: 'Bus', durationMinutes: 15, source: 'osrm' },
          ],
        },
      },
    });
  const warning: ActivityWarning = { code: 'far_from_previous', severity: 'warn', message: 'A long walk.' };

  it('offers the faster way, as one change of the chosen option', () => {
    const before = walking();
    const offered = changes(fixes(before, 'lunch', warning));
    expect(offered[0]?.text).toBe('Go by bus, 15 min');
    expect(offered[0]?.ops[0]).toEqual({
      op: 'update_activity',
      activityId: 'duomo',
      patch: { selectedTransportOptionId: 'transit' },
    });
    expect(times(after(before, offered[0]!))).toEqual(times(before));
  });

  it('asks for something closer only where suggestions work', () => {
    expect(fixes(walking(), 'lunch', warning).map((f) => f.text)).toContain('Find something closer');
    expect(fixes(walking(), 'lunch', warning, { canPlan: false }).map((f) => f.kind)).not.toContain(
      'alternatives',
    );
  });
});

describe('advice about a day or the trip', () => {
  const about = (message: string, code: ActivityWarning['code']) =>
    fixesFor({ warning: { code, severity: 'info', message } }, context(trip()));

  it('turns pace and meal advice into a re-plan of that day', () => {
    expect(
      about('Day 2 has 7 stops; a relaxed pace suggests at most 4.', 'outside_day_window'),
    ).toMatchObject([{ kind: 'replan', dayNumber: 2, text: 'Slow down day 2' }]);
    expect(
      about('Day 1 leaves no time for lunch between 11:30 and 15:00.', 'tight_connection'),
    ).toMatchObject([{ kind: 'replan', dayNumber: 1, text: 'Make time for lunch' }]);
  });

  it('links an overspend to the budget, with or without a model', () => {
    expect(about('Over budget.', 'over_budget').map((f) => f.kind)).toEqual(['budget', 'replan']);
    expect(
      fixesFor(
        { warning: { code: 'over_budget', severity: 'warn', message: 'Over.' } },
        context(trip(), { canPlan: false }),
      ).map((f) => f.kind),
    ).toEqual(['budget']);
  });
});
