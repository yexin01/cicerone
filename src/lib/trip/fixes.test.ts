// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { applyOps } from '../../../shared/engine/ops.ts';
import { validateItinerary } from '../../../shared/engine/validate.ts';
import type { ActivityWarning, Itinerary, OpeningHours } from '../../../shared/schemas.ts';
import { sampleItinerary } from '../../test/msw/fixtures.ts';
import { fixesFor, type Fix, type FixContext } from './fixes.ts';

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
    const offered = (today: string) =>
      changes(fixes(before, 'boboli', warning, { hours: elsewhere, today })).map((f) => f.text);
    expect(offered('2026-05-01')).toEqual(['Move to day 1, when it is open']);
    expect(offered('2026-05-05')).toEqual([]);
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
