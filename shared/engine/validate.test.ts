import { describe, expect, it, vi } from 'vitest';
import { act, leg, option, trip } from '../__fixtures__/builders.ts';
import type { Activity, DayPlan, Itinerary, OpeningHours } from '../schemas.ts';
import { mergeWarnings, validateItinerary } from './validate.ts';
import type { DayFindings, ValidationContext } from './validate.ts';

const verified = { place: { provider: 'google' as const, id: 'p1' }, verification: 'verified' as const };

const check = (activities: Activity[], ctx?: ValidationContext, overrides?: Partial<Itinerary>) =>
  validateItinerary(trip([activities], overrides), ctx);

const codes = (result: ReturnType<typeof validateItinerary>, id: string) =>
  (result.byActivity[id] ?? []).map((w) => w.code);

// Monday (2026-05-04) 10:00-18:00.
const mondayHours: OpeningHours = {
  periods: [{ open: { day: 1, hour: 10, minute: 0 }, close: { day: 1, hour: 18, minute: 0 } }],
};

describe('timing', () => {
  it('accepts a sensible day', () => {
    const result = check([
      act('a', '10:00', { ...verified, leg: leg(option('walk', 10)) }),
      act('b', '11:15', verified),
    ]);
    expect(result).toEqual({ byActivity: {}, trip: [], score: 100 });
  });

  it('flags overlaps, including with a long earlier visit', () => {
    const result = check([
      act('long', '09:00', { ...verified, durationMinutes: 240 }),
      act('short', '09:30', { ...verified, durationMinutes: 30 }),
      act('later', '11:00', verified),
    ]);
    expect(codes(result, 'short')).toEqual(['overlap']);
    expect(codes(result, 'later')).toEqual(['overlap']);
    expect(result.byActivity.later?.[0]?.message).toContain('"long"');
    expect(result.byActivity.later?.[0]?.message).toContain('13:00');
    expect(result.score).toBe(70);
  });

  it('adds locked_conflict to whichever overlapping activity is fixed', () => {
    const result = check([
      act('a', '09:00', { ...verified, durationMinutes: 120, isLocked: true }),
      act('b', '10:00', verified),
    ]);
    expect(codes(result, 'a')).toEqual(['locked_conflict']);
    expect(codes(result, 'b')).toEqual(['overlap']);
  });

  it('flags a connection shorter than the selected leg', () => {
    const a = act('a', '10:00', { ...verified, leg: leg(option('transit', 30, { label: 'Metro' })) });
    const tight = check([a, act('b', '11:10', verified)]);
    expect(codes(tight, 'b')).toEqual(['tight_connection']);
    expect(tight.byActivity.b?.[0]?.message).toMatch(/10 min.*"b" at 11:10.*30 min by Metro/);
    expect(codes(check([a, act('b', '11:10', { ...verified, isLocked: true })]), 'b')).toEqual([
      'locked_conflict',
    ]);
    expect(codes(check([a, act('b', '11:30', verified)]), 'b')).toEqual([]);
  });

  it('checks the preferred day window but leaves transfers alone', () => {
    const result = check(
      [
        act('early', '07:00', verified),
        act('flight', '05:00', { type: 'logistics' }),
        act('late', '21:30', verified),
      ],
      { preferences: { dayStart: '09:00', dayEnd: '22:00' } },
    );
    expect(codes(result, 'early')).toEqual(['outside_day_window']);
    expect(codes(result, 'late')).toEqual(['outside_day_window']);
    expect(codes(result, 'flight')).toEqual([]);
  });

  it('flags running past midnight without preferences', () => {
    const result = check([act('a', '23:30', verified)]);
    expect(codes(result, 'a')).toEqual(['outside_day_window']);
  });

  it('keeps day one after arrival and the last day before departure', () => {
    const logistics = {
      arrival: { type: 'flight' as const, location: 'FLR', time: '14:00' },
      departure: { type: 'train' as const, location: 'SMN', time: '17:00' },
      accommodation: { name: '', address: '' },
    };
    const result = validateItinerary(
      trip(
        [
          [
            act('tooSoon', '13:00', verified),
            act('rushed', '14:30', verified),
            act('fine', '16:00', verified),
          ],
          [act('ok', '10:00', verified), act('close', '15:45', verified), act('missed', '16:50', verified)],
        ],
        { logistics },
      ),
    );
    expect(result.byActivity.tooSoon?.[0]).toMatchObject({ code: 'outside_day_window', severity: 'error' });
    expect(result.byActivity.rushed?.[0]).toMatchObject({ code: 'outside_day_window', severity: 'warn' });
    expect(result.byActivity.fine).toBeUndefined();
    expect(result.byActivity.ok).toBeUndefined();
    expect(result.byActivity.close?.[0]).toMatchObject({ code: 'outside_day_window', severity: 'warn' });
    expect(result.byActivity.missed?.[0]).toMatchObject({ code: 'outside_day_window', severity: 'error' });
    expect(result.byActivity.missed?.[0]?.message).toContain('17:00');
  });

  it('counts a departure in the small hours as the end of the evening before', () => {
    const logistics = {
      arrival: { type: 'flight' as const, location: '', time: '' },
      departure: { type: 'flight' as const, location: 'FLR', time: '01:30' },
      accommodation: { name: '', address: '' },
    };
    const evening = [act('dinner', '20:00', verified), act('bar', '22:00', verified)];
    const two = validateItinerary(trip([[act('first', '20:00', verified)], evening, []], { logistics }));
    expect(two.byActivity.first).toBeUndefined();
    expect(two.byActivity.dinner).toBeUndefined();
    expect(two.byActivity.bar?.[0]).toMatchObject({ code: 'outside_day_window', severity: 'warn' });
    expect(two.byActivity.bar?.[0]?.message).toContain('your flight at 01:30');
    // on a day trip, the night after it is meant
    const one = validateItinerary(trip([evening], { logistics }));
    expect(one.byActivity.dinner).toBeUndefined();
    expect(one.byActivity.bar?.[0]?.code).toBe('outside_day_window');
  });
});

describe('opening hours', () => {
  const ctx = { hoursByPlaceId: { p1: mondayHours } };

  it('flags closed and partial visits', () => {
    const closed = check([act('a', '09:00', verified)], ctx);
    expect(closed.byActivity.a?.[0]).toMatchObject({ code: 'closed', severity: 'error' });
    expect(closed.byActivity.a?.[0]?.message).toBe('"a" is closed at 09:00 on Monday; it opens at 10:00.');
    const partial = check([act('a', '17:30', verified)], ctx);
    expect(partial.byActivity.a?.[0]).toMatchObject({ code: 'closed', severity: 'warn' });
    expect(partial.byActivity.a?.[0]?.message).toContain('closes at 18:00');
    expect(check([act('a', '10:00', verified)], ctx).byActivity).toEqual({});
    const tuesday = validateItinerary(trip([[], [act('a', '10:00', verified)]]), ctx);
    expect(tuesday.byActivity.a?.[0]?.message).toBe('"a" is closed on Tuesday.');
  });

  it('notes unknown hours only where they matter and only once looked up', () => {
    const activities = [
      act('museum', '10:00', verified),
      act('park', '12:00', { ...verified, type: 'nature' }),
    ];
    expect(check(activities).byActivity).toEqual({});
    const result = check(activities, { hoursByPlaceId: {} });
    expect(codes(result, 'museum')).toEqual(['hours_unknown']);
    expect(codes(result, 'park')).toEqual([]);
  });

  it('says so when a sight of unknown hours comes after most of them have closed', () => {
    const said = (time: string, extra: Partial<Activity> = {}) =>
      check([act('church', time, { ...verified, ...extra })], { hoursByPlaceId: {} }).byActivity.church;
    expect(said('10:00')?.[0]?.message).toBe('Opening hours for "church" are unknown; check before you go.');
    expect(said('18:40')).toEqual([
      {
        code: 'hours_unknown',
        severity: 'info',
        message:
          'Opening hours for "church" are unknown, and many sights close by 18:00: check before you go.',
      },
    ]);
    expect(said('20:00', { tags: ['evening'] })?.[0]?.message).not.toContain('18:00');
    expect(said('20:00', { type: 'food' })?.[0]?.message).not.toContain('18:00');
  });

  it('is not confused by ids that collide with object properties', () => {
    const odd = act('a', '10:00', { place: { provider: 'mock', id: 'constructor' } });
    expect(codes(check([odd], { hoursByPlaceId: {} }), 'a')).toEqual(['hours_unknown']);
  });
});

describe('places and distances', () => {
  const at = (id: string, time: string, lat: number, extra: Partial<Activity> = {}) =>
    act(id, time, { ...verified, coordinates: { lat, lng: 11.25 }, ...extra });

  it('labels venues that are not matched to a real place', () => {
    const result = check([
      act('venue', '09:00'),
      act('walk', '11:00', { type: 'leisure' }),
      act('checked', '13:00', { verification: 'verified' }),
    ]);
    expect(codes(result, 'venue')).toEqual(['unverified_place']);
    expect(Object.keys(result.byActivity)).toEqual(['venue']);
  });

  it('keeps what a check said about a place: that is more than that none is set', () => {
    const missing = { code: 'unverified_place' as const, severity: 'warn' as const, message: 'Not found.' };
    const unsure = { ...missing, severity: 'info' as const, message: 'Maybe another one.' };
    const result = check([
      act('missing', '09:00', { warnings: [missing] }),
      act('unsure', '11:00', { ...verified, verification: 'ambiguous', warnings: [unsure] }),
      act('found', '13:00', { ...verified, warnings: [missing] }),
      // the engine's own words, about a title that has changed since
      act('renamed', '15:00', { warnings: [{ ...unsure, message: '"Old name" has not been matched.' }] }),
    ]);
    expect(result.byActivity['missing']).toEqual([missing]);
    expect(result.byActivity['unsure']).toEqual([unsure]);
    expect(result.byActivity['found']).toBeUndefined();
    expect(result.byActivity['renamed']?.map((w) => w.message)).toEqual([
      expect.stringContaining('"renamed"'),
    ]);
  });

  it('flags walks longer than the limit, even when a model claimed they were short', () => {
    const a = at('a', '09:00', 43.77, { leg: leg(option('walk', 10, { source: 'llm' })) });
    const far = check([a, at('b', '12:00', 43.81)]);
    expect(codes(far, 'b')).toEqual(['far_from_previous']);
    const routed = at('a', '09:00', 43.77, { leg: leg(option('walk', 20, { source: 'google' })) });
    expect(codes(check([routed, at('b', '12:00', 43.81)]), 'b')).toEqual([]);
    expect(
      codes(check([routed, at('b', '12:00', 43.771)], { preferences: { maxWalkMinutes: 15 } }), 'b'),
    ).toEqual(['far_from_previous']);
    const transit = at('a', '09:00', 43.77, { leg: leg(option('transit', 30)) });
    expect(codes(check([transit, at('b', '12:00', 43.81)]), 'b')).toEqual([]);
  });

  it('mentions very long hops that have no leg yet, except around transfers', () => {
    const result = check([at('a', '09:00', 43.77), at('b', '12:00', 43.9)]);
    expect(result.byActivity.b?.[0]).toMatchObject({ code: 'far_from_previous', severity: 'info' });
    expect(result.byActivity.b?.[0]?.message).toContain('14 km');
    const train = check([at('a', '09:00', 43.77, { type: 'transport' }), at('b', '12:00', 43.9)]);
    expect(train.byActivity).toEqual({});
  });
});

describe('trip-level advice', () => {
  it('reports going over budget', () => {
    const result = check([act('a', '10:00', { ...verified, estimatedCost: 120 })], {}, { totalBudget: 100 });
    expect(result.trip).toHaveLength(1);
    expect(result.trip[0]).toMatchObject({ code: 'over_budget', severity: 'warn' });
    expect(result.trip[0]?.message).toContain('€20 over your €100');
  });

  it('notes an overfull day for the chosen pace', () => {
    const activities = ['09', '10', '11', '13', '15'].map((h) =>
      act(`s${h}`, `${h}:00`, { ...verified, type: 'leisure' }),
    );
    expect(check(activities).trip.filter((w) => w.message.includes('pace'))).toEqual([]);
    const relaxed = check(activities, { preferences: { pace: 'relaxed' } });
    expect(relaxed.trip[0]).toMatchObject({ code: 'outside_day_window', severity: 'info' });
    expect(relaxed.trip[0]?.message).toContain('5 stops');
  });

  it('notes a full day with no time to eat', () => {
    const busy = [
      act('a', '09:00', { ...verified, durationMinutes: 420 }),
      act('b', '16:30', { ...verified, durationMinutes: 120 }),
    ];
    expect(check(busy).trip.map((w) => w.message)).toEqual([
      'Day 1 leaves no time for lunch between 11:30 and 15:00.',
    ]);
    const fed = [
      act('a', '09:00', { ...verified, durationMinutes: 180 }),
      act('lunch', '12:00', { ...verified, type: 'food' }),
      act('b', '13:00', { ...verified, durationMinutes: 180 }),
    ];
    expect(check(fed).trip).toEqual([]);
    const gap = [
      act('a', '09:00', { ...verified, durationMinutes: 180 }),
      act('b', '13:00', { ...verified, durationMinutes: 180 }),
    ];
    expect(check(gap).trip).toEqual([]);
  });

  it('does not look at days that are over', () => {
    const messy = trip([
      [act('a', '09:00'), act('b', '09:00')],
      [act('c', '09:00'), act('d', '09:00')],
    ]);
    const result = validateItinerary(messy, { now: { date: '2026-05-05', time: '08:00' } });
    expect(Object.keys(result.byActivity).sort()).toEqual(['c', 'd']);
    expect(validateItinerary(messy, { now: { date: '2026-06-01', time: '00:00' } }).score).toBe(100);
  });

  it('handles an empty trip and bounds the score', () => {
    expect(validateItinerary(trip([[]]))).toEqual({ byActivity: {}, trip: [], score: 100 });
    const pileUp = Array.from({ length: 12 }, (_, i) => act(`x${i}`, '10:00'));
    expect(check(pileUp).score).toBe(0);
  });
});

describe('mergeWarnings', () => {
  it('replaces engine warnings and keeps the others', () => {
    const source = trip([
      [
        act('a', '09:00', {
          ...verified,
          warnings: [
            { code: 'weather', severity: 'info', message: 'Rain' },
            { code: 'overlap', severity: 'error', message: 'stale' },
          ],
        }),
        act('b', '09:30', verified),
      ],
    ]);
    const merged = mergeWarnings(source, validateItinerary(source));
    const [a, b] = merged.days[0]!.activities;
    expect(a?.warnings).toEqual([{ code: 'weather', severity: 'info', message: 'Rain' }]);
    expect(b?.warnings?.map((w) => w.code)).toEqual(['overlap']);
    expect(source.days[0]?.activities[1]?.warnings).toBeUndefined();
    expect(mergeWarnings(merged, validateItinerary(merged))).toBe(merged);
  });

  it('removes the field when nothing is left', () => {
    const source = trip([
      [
        act('a', '09:00', {
          ...verified,
          warnings: [{ code: 'overlap', severity: 'error', message: 'old' }],
        }),
      ],
    ]);
    const merged = mergeWarnings(source, validateItinerary(source));
    expect(merged.days[0]?.activities[0]).not.toHaveProperty('warnings');
  });
});

describe('closures verified earlier', () => {
  const closed = { code: 'closed' as const, severity: 'error' as const, message: '"a" is closed on Monday.' };
  const museum = act('a', '10:00', { ...verified, warnings: [closed] });
  const itinerary = trip([[museum]]);

  it('survive a check made without opening hours', () => {
    const result = validateItinerary(itinerary);
    expect(result.byActivity.a).toEqual([closed]);
    expect(result.score).toBeLessThan(100);
    expect(mergeWarnings(itinerary, result)).toBe(itinerary);
    expect(validateItinerary(itinerary, { hoursByPlaceId: {} }).byActivity.a).toEqual([closed]);
  });

  it('are replaced once hours are known', () => {
    const hoursByPlaceId = { [museum.place!.id]: { periods: [{ open: { day: 0, hour: 0, minute: 0 } }] } };
    const result = validateItinerary(itinerary, { hoursByPlaceId });
    expect(result.byActivity.a).toBeUndefined();
    expect(mergeWarnings(itinerary, result).days[0]?.activities[0]).not.toHaveProperty('warnings');
  });
});

describe('past midnight', () => {
  // Monday 18:00 to Tuesday 02:00.
  const lateBar: OpeningHours = {
    periods: [{ open: { day: 1, hour: 18, minute: 0 }, close: { day: 2, hour: 2, minute: 0 } }],
  };
  const night = [
    act('dinner', '20:00', { ...verified, type: 'leisure' }),
    act('bar', '00:30', { ...verified, type: 'nightlife' }),
  ];

  it('checks a late stop against the night it belongs to', () => {
    const result = check(
      night,
      { hoursByPlaceId: { p1: lateBar } },
      { preferences: { dayStart: '09:00', dayEnd: '02:00' } },
    );
    expect(result.byActivity).toEqual({});
  });

  it('counts it as after the day, not before it, and after that evening arrival', () => {
    const logistics = {
      arrival: { type: 'flight' as const, location: 'FLR', time: '18:00' },
      departure: { type: 'flight' as const, location: '', time: '' },
      accommodation: { name: '', address: '' },
    };
    const result = check(night, {}, { logistics, preferences: { dayStart: '09:00', dayEnd: '22:00' } });
    expect(result.byActivity.bar).toHaveLength(1);
    expect(result.byActivity.bar?.[0]?.message).toBe('"bar" ends at 01:30, after your day ends at 22:00.');
  });

  it('sees an overlap with an evening that runs past midnight', () => {
    const result = check([
      act('show', '23:00', { ...verified, durationMinutes: 180 }),
      act('bar', '00:30', { ...verified, type: 'nightlife' }),
    ]);
    expect(codes(result, 'bar')).toContain('overlap');
  });

  it('reads a day end after midnight even when no day start is set', () => {
    const result = check([act('a', '10:00', verified)], {}, { preferences: { dayEnd: '01:00' } });
    expect(result.byActivity).toEqual({});
  });
});

describe('many versions of one plan', () => {
  it('finds the same when the days that stay are not checked again', () => {
    const clash = [act('a', '10:00', { durationMinutes: 120 }), act('b', '11:00')];
    const before = trip([clash, [act('c', '10:00', verified)], clash.map((a) => ({ ...a, id: `${a.id}3` }))]);
    const plain = { hoursByPlaceId: { p1: mondayHours } };
    const ctx = { ...plain, checked: new WeakMap<DayPlan, DayFindings>() };
    expect(validateItinerary(before, ctx)).toEqual(validateItinerary(before, plain));
    const first = ctx.checked.get(before.days[0]!);

    const [monday, tuesday, wednesday] = before.days;
    const moved = {
      ...tuesday!,
      activities: [act('c', '10:00', { durationMinutes: 90 }), act('d', '11:00')],
    };
    const after = { ...before, days: [monday!, moved, wednesday!] };
    const result = validateItinerary(after, ctx);
    expect(result).toEqual(validateItinerary(after, plain));
    expect(codes(result, 'd')).toContain('overlap');
    expect(ctx.checked.get(monday!)).toBe(first);
  });
});

describe('messages', () => {
  it('format money the same way whatever the locale of the machine', () => {
    const RealNumber = Intl.NumberFormat;
    vi.spyOn(Intl, 'NumberFormat').mockImplementation(function (locale, options) {
      return new RealNumber(locale ?? 'de-DE', options);
    });
    const result = check([act('a', '10:00', { ...verified, estimatedCost: 120 })], {}, { totalBudget: 100 });
    expect(result.trip[0]?.message).toContain('€20 over your €100');
  });
});
