import { describe, expect, it, vi } from 'vitest';
import { act, leg, option, random, trip } from '../__fixtures__/builders.ts';
import type { ItineraryOp } from '../ops.ts';
import type { Activity, Itinerary } from '../schemas.ts';
import { ItinerarySchema } from '../schemas.ts';
import { applyOps, describeOps, diffItineraries } from './ops.ts';
import { addDays } from './time.ts';

const base = () =>
  trip([
    [
      act('uffizi', '09:00', { title: 'Uffizi Gallery', durationMinutes: 120, leg: leg(option('walk', 10)) }),
      act('lunch', '12:30', { title: 'Lunch at Zeb', type: 'food', leg: leg(option('walk', 15)) }),
      act('duomo', '14:00', { title: 'Duomo', isLocked: true, leg: leg(option('walk', 5)) }),
      act('dinner', '19:30', { title: 'Trattoria Mario', type: 'food' }),
    ],
    [act('boboli', '10:00', { title: 'Boboli Gardens', type: 'nature' })],
  ]);

const stops = (itinerary: Itinerary, dayIndex: number) =>
  itinerary.days[dayIndex]!.activities.map((a) => `${a.id}@${a.time}`);
const find = (itinerary: Itinerary, id: string) =>
  itinerary.days.flatMap((d) => d.activities).find((a) => a.id === id);

const apply = (ops: ItineraryOp[], options: Parameters<typeof applyOps>[2] = {}, source = base()) =>
  applyOps(source, ops, options);

describe('add_activity', () => {
  const gelato = { title: 'Gelato', type: 'food' as const, durationMinutes: 30 };

  it('slots a timed activity by time and keeps that time', () => {
    const result = apply([
      { op: 'add_activity', dayNumber: 1, activityId: 'g', activity: { ...gelato, time: '17:00' } },
    ]);
    expect(result.errors).toEqual([]);
    expect(stops(result.itinerary, 0)).toEqual([
      'uffizi@09:00',
      'lunch@12:30',
      'duomo@14:00',
      'g@17:00',
      'dinner@19:30',
    ]);
    expect(find(result.itinerary, 'g')).toMatchObject({
      feedback: 'neutral',
      verification: 'unverified',
      isLocked: false,
      estimatedCost: 0,
    });
    expect(result.changedDayNumbers).toEqual([1]);
    expect(result.applied).toBe(1);
  });

  it('places an untimed activity after the requested stop and generates an id', () => {
    const result = apply(
      [{ op: 'add_activity', dayNumber: 2, afterActivityId: 'boboli', activity: gelato }],
      {
        newId: () => 'fresh',
      },
    );
    expect(stops(result.itinerary, 1)).toEqual(['boboli@10:00', 'fresh@11:15']);
  });

  it('inserts by index and keeps meals where they were', () => {
    const result = apply([
      {
        op: 'add_activity',
        dayNumber: 1,
        index: 0,
        activityId: 'c',
        activity: { ...gelato, type: 'culture' },
      },
    ]);
    expect(stops(result.itinerary, 0).slice(0, 3)).toEqual(['c@09:00', 'uffizi@09:45', 'lunch@12:30']);
  });

  it('marks activities with a real place as verified', () => {
    const result = apply([
      {
        op: 'add_activity',
        dayNumber: 2,
        activityId: 'v',
        activity: { ...gelato, place: { provider: 'google', id: 'x' } },
      },
    ]);
    expect(find(result.itinerary, 'v')?.verification).toBe('verified');
  });

  it('keeps the doubt about a place that may not be the one meant', () => {
    const activity = {
      ...gelato,
      place: { provider: 'osm' as const, id: 'x' },
      verification: 'ambiguous' as const,
    };
    const added = apply([{ op: 'add_activity', dayNumber: 2, activityId: 'v', activity }]);
    const replaced = apply([{ op: 'replace_activity', activityId: 'uffizi', activity }]);
    const { place, verification } = activity;
    const updated = apply([{ op: 'update_activity', activityId: 'uffizi', patch: { place, verification } }]);
    expect(find(added.itinerary, 'v')?.verification).toBe('ambiguous');
    expect(find(replaced.itinerary, 'uffizi')?.verification).toBe('ambiguous');
    expect(find(updated.itinerary, 'uffizi')?.verification).toBe('ambiguous');
  });

  it('takes the doubt away when the very same place is picked for sure', () => {
    const place = { provider: 'osm' as const, id: 'x' };
    const doubtful = apply([
      { op: 'update_activity', activityId: 'uffizi', patch: { place, verification: 'ambiguous' } },
    ]).itinerary;
    const picked = (verification?: 'verified') =>
      find(
        apply([{ op: 'update_activity', activityId: 'uffizi', patch: { place, verification } }], {}, doubtful)
          .itinerary,
        'uffizi',
      )?.verification;
    expect(picked('verified')).toBe('verified');
    expect(picked()).toBe('ambiguous');
  });

  it('confirms no stop that comes without a place', () => {
    const activity = { ...gelato, verification: 'verified' as const };
    const added = apply([{ op: 'add_activity', dayNumber: 2, activityId: 'v', activity }]);
    expect(find(added.itinerary, 'v')?.verification).toBe('unverified');
    const claimed = apply(
      [{ op: 'update_activity', activityId: 'v', patch: { verification: 'verified' } }],
      {},
      added.itinerary,
    );
    expect(find(claimed.itinerary, 'v')?.verification).toBe('unverified');
  });

  it('clears the leg that pointed at the old neighbour', () => {
    const result = apply([{ op: 'add_activity', dayNumber: 1, afterActivityId: 'uffizi', activity: gelato }]);
    expect(find(result.itinerary, 'uffizi')?.leg).toBeUndefined();
    expect(find(result.itinerary, 'lunch')?.leg).toBeDefined();
  });

  it('rejects bad references and duplicate ids', () => {
    const result = apply([
      { op: 'add_activity', dayNumber: 9, activity: gelato },
      { op: 'add_activity', dayNumber: 1, afterActivityId: 'boboli', activity: gelato },
      { op: 'add_activity', dayNumber: 1, activityId: 'uffizi', activity: gelato },
    ]);
    expect(result.errors.map((e) => e.index)).toEqual([0, 1, 2]);
    expect(result.applied).toBe(0);
    expect(result.changedDayNumbers).toEqual([]);
  });
});

describe('remove_activity', () => {
  it('removes, clears the neighbouring leg and closes up what follows', () => {
    const source = trip([
      [act('a', '09:00', { leg: leg(option('walk', 5)) }), act('b', '10:15'), act('c', '15:00')],
    ]);
    const result = apply([{ op: 'remove_activity', activityId: 'b' }], {}, source);
    expect(stops(result.itinerary, 0)).toEqual(['a@09:00', 'c@10:15']);
    expect(find(result.itinerary, 'a')?.leg).toBeUndefined();
  });

  it('never drags a meal forward into the gap', () => {
    const result = apply([{ op: 'remove_activity', activityId: 'uffizi' }]);
    expect(stops(result.itinerary, 0)).toEqual(['lunch@12:30', 'duomo@14:00', 'dinner@19:30']);
  });

  it('keeps departures and bookings put', () => {
    const source = trip([
      [
        act('a', '09:00', { durationMinutes: 120 }),
        act('b', '11:30'),
        act('fly', '18:00', { type: 'logistics' }),
      ],
    ]);
    const result = apply([{ op: 'remove_activity', activityId: 'b' }], {}, source);
    expect(stops(result.itinerary, 0)).toEqual(['a@09:00', 'fly@18:00']);
  });

  it('reports unknown ids without failing', () => {
    const result = apply([{ op: 'remove_activity', activityId: 'nope' }]);
    expect(result.errors).toEqual([{ index: 0, message: 'That activity is no longer in the trip.' }]);
    expect(result.itinerary).toEqual(base());
  });
});

describe('a stop that is meant for the evening', () => {
  /** When the terrace is visited once the museum before it has gone. */
  const withoutMuseum = (time: string, tags: string[]) => {
    const museum = act('museum', '14:30', { durationMinutes: 90 });
    const source = trip([[act('duomo', '13:00'), museum, act('terrace', time, { type: 'nature', tags })]]);
    const { itinerary } = apply([{ op: 'remove_activity', activityId: 'museum' }], {}, source);
    return find(itinerary, 'terrace')?.time;
  };

  it('stays there when what came before it is gone, as dinner does', () => {
    expect(withoutMuseum('18:45', ['outdoor', 'evening'])).toBe('18:45');
    expect(withoutMuseum('18:45', ['outdoor'])).toBe('14:15');
  });

  it('is like any other once the traveler has moved it to the afternoon', () => {
    expect(withoutMuseum('16:15', ['outdoor', 'evening'])).toBe('14:15');
  });
});

describe('an hour the traveler asked for', () => {
  /** A guided tour at half past three, after a morning with room to spare. */
  const planned = (time = '15:30') =>
    trip([
      [
        act('museum', '09:30'),
        act('lunch', '13:00', { type: 'food' }),
        act('tour', time, { timeChosen: true }),
      ],
    ]);
  const tour = (itinerary: Itinerary) => find(itinerary, 'tour');

  it('is kept when what came before it is gone, at any time of day', () => {
    for (const time of ['15:30', '20:00']) {
      const { itinerary } = apply([{ op: 'remove_activity', activityId: 'lunch' }], {}, planned(time));
      expect(tour(itinerary)).toMatchObject({ time, timeChosen: true });
    }
  });

  it('comes with a stop that is added or edited by hand, and with one that takes its place', () => {
    const added = apply(
      [
        {
          op: 'add_activity',
          dayNumber: 2,
          activityId: 'show',
          activity: { title: 'Show', type: 'culture', durationMinutes: 60, time: '16:00', timeChosen: true },
        },
        { op: 'update_activity', activityId: 'boboli', patch: { time: '11:00', timeChosen: true } },
      ],
      {},
    ).itinerary;
    const alone = apply([{ op: 'remove_activity', activityId: 'boboli' }], {}, added).itinerary;
    expect(find(added, 'boboli')).toMatchObject({ time: '11:00', timeChosen: true });
    expect(find(alone, 'show')?.time).toBe('16:00');

    const other = { title: 'Another tour', type: 'culture' as const, durationMinutes: 60 };
    const swapped = (activity: typeof other & { time?: string }) =>
      tour(apply([{ op: 'replace_activity', activityId: 'tour', activity }], {}, planned()).itinerary);
    expect(swapped(other)?.timeChosen).toBe(true);
    expect(swapped({ ...other, time: '17:00' })?.timeChosen).toBeUndefined();
  });

  it.each<[string, Partial<Activity>]>([
    ['a tour that starts at nine', { timeChosen: true }],
    ['breakfast', { type: 'food' }],
  ])('is kept at the top of a day that begins later: %s', (_name, extra) => {
    const plan = trip([[act('early', '09:00', extra), act('museum', '11:00')], [act('forum', '11:30')]]);
    const move: ItineraryOp = { op: 'move_activity', activityId: 'early', toDayNumber: 2, toIndex: 0 };
    expect(stops(apply([move], {}, plan).itinerary, 1)).toEqual(['early@09:00', 'forum@10:15']);
  });

  it('gives way when the stop is put ahead of something earlier', () => {
    const ahead: ItineraryOp = { op: 'move_activity', activityId: 'tour', toDayNumber: 1, toIndex: 1 };
    const { itinerary } = apply([ahead], {}, planned());
    expect(stops(itinerary, 0)).toEqual(['museum@09:30', 'tour@10:45', 'lunch@13:00']);
    expect(tour(itinerary)).not.toHaveProperty('timeChosen');
  });
});

describe('update_activity', () => {
  const update = (
    activityId: string,
    patch: Extract<ItineraryOp, { op: 'update_activity' }>['patch'],
  ): ItineraryOp => ({
    op: 'update_activity',
    activityId,
    patch,
  });

  it('records notes and feedback without rescheduling the day', () => {
    const source = trip([[act('a', '09:00', { leg: leg(option('walk', 5)) }), act('b', '15:00')]]);
    const result = apply(
      [update('a', { userNotes: 'bring water', feedback: 'like', actualCost: 12 })],
      {},
      source,
    );
    expect(stops(result.itinerary, 0)).toEqual(['a@09:00', 'b@15:00']);
    expect(find(result.itinerary, 'a')).toMatchObject({
      userNotes: 'bring water',
      feedback: 'like',
      actualCost: 12,
    });
    expect(find(result.itinerary, 'a')?.leg).toBeDefined();
    expect(result.changedDayNumbers).toEqual([1]);
  });

  it('takes a recorded amount away again, and does nothing where there is none', () => {
    const source = trip([[act('a', '09:00', { actualCost: 12 }), act('b', '15:00')]]);
    const result = apply([update('a', { actualCost: null })], {}, source);
    expect(find(result.itinerary, 'a')).not.toHaveProperty('actualCost');
    expect(ItinerarySchema.safeParse(result.itinerary).success).toBe(true);
    expect(apply([update('b', { actualCost: null })], {}, source).changedDayNumbers).toEqual([]);
  });

  it('lengthens a visit and pushes what follows, not what precedes', () => {
    const source = trip([[act('a', '09:00'), act('b', '14:00'), act('c', '15:15')]]);
    const result = apply([update('b', { durationMinutes: 180 })], {}, source);
    expect(stops(result.itinerary, 0)).toEqual(['a@09:00', 'b@14:00', 'c@17:15']);
  });

  it('honours a new start time, reordering if needed', () => {
    const result = apply([update('dinner', { time: '11:00' })]);
    expect(result.itinerary.days[0]?.activities.map((a) => a.id)).toEqual([
      'uffizi',
      'dinner',
      'lunch',
      'duomo',
    ]);
    expect(find(result.itinerary, 'dinner')?.time).toBe('11:15');
  });

  it('delays the whole day when the first stop starts later', () => {
    const source = trip([[act('a', '09:00'), act('b', '10:15')]]);
    expect(stops(apply([update('a', { time: '10:00' })], {}, source).itinerary, 0)).toEqual([
      'a@10:00',
      'b@11:15',
    ]);
    expect(stops(apply([update('a', { time: '08:00' })], {}, source).itinerary, 0)).toEqual([
      'a@08:00',
      'b@09:15',
    ]);
  });

  it('switches transport and reschedules the arrival', () => {
    const source = trip([
      [
        act('a', '09:00', {
          leg: { options: [option('walk', 30), option('taxi', 10)], selectedOptionId: 'walk' },
        }),
        act('b', '10:30'),
      ],
    ]);
    const result = apply([update('a', { selectedTransportOptionId: 'taxi' })], {}, source);
    expect(find(result.itinerary, 'a')?.leg?.selectedOptionId).toBe('taxi');
    expect(stops(result.itinerary, 0)).toEqual(['a@09:00', 'b@10:10']);
    const bad = apply([update('a', { selectedTransportOptionId: 'rocket' })], {}, source);
    expect(bad.errors).toHaveLength(1);
  });

  it('drops stale place data when the place changes', () => {
    const source = trip([
      [
        act('a', '09:00', { leg: leg(option('walk', 5)) }),
        act('b', '10:15', {
          place: { provider: 'google', id: 'old' },
          verification: 'verified',
          coordinates: { lat: 1, lng: 1 },
          googleMapsUrl: 'https://maps.example/old',
          leg: leg(option('walk', 5)),
        }),
        act('c', '12:00'),
      ],
    ]);
    const moved = apply([update('b', { coordinates: { lat: 2, lng: 2 } })], {}, source);
    expect(find(moved.itinerary, 'b')).toMatchObject({
      verification: 'unverified',
      coordinates: { lat: 2, lng: 2 },
    });
    expect(find(moved.itinerary, 'b')?.place).toBeUndefined();
    expect(find(moved.itinerary, 'b')?.googleMapsUrl).toBeUndefined();
    expect(find(moved.itinerary, 'a')?.leg).toBeUndefined();
    expect(find(moved.itinerary, 'b')?.leg).toBeUndefined();
    const swapped = apply([update('b', { place: { provider: 'google', id: 'new' } })], {}, source);
    expect(find(swapped.itinerary, 'b')?.coordinates).toBeUndefined();
    expect(find(swapped.itinerary, 'b')?.verification).toBe('verified');
  });

  it('protects locked activities from the agent but not their notes', () => {
    const options = { respectLocks: true };
    for (const patch of [
      { time: '15:00' },
      { durationMinutes: 30 },
      { isLocked: false },
      { title: 'Other' },
    ]) {
      const result = apply([update('duomo', patch)], options);
      expect(result.errors[0]?.message).toContain('locked');
      expect(result.itinerary).toEqual(base());
    }
    const notes = apply(
      [update('duomo', { userNotes: 'meet at the door', feedback: 'like', time: '14:00' })],
      options,
    );
    expect(notes.errors).toEqual([]);
    expect(find(notes.itinerary, 'duomo')?.userNotes).toBe('meet at the door');
    expect(apply([update('duomo', { isLocked: false })]).errors).toEqual([]);
  });

  it('counts an unchanged patch as applied without touching the day', () => {
    const result = apply([update('uffizi', { time: '09:00' })]);
    expect(result).toMatchObject({ applied: 1, changedDayNumbers: [], errors: [] });
  });
});

describe('replace_activity', () => {
  const replacement = { title: 'Accademia', type: 'culture' as const, durationMinutes: 90 };

  it('keeps the slot and id, with a clean slate', () => {
    const source = base();
    source.days[0]!.activities[0]!.userNotes = 'tickets for the Uffizi';
    const result = apply(
      [{ op: 'replace_activity', activityId: 'uffizi', activity: replacement }],
      {},
      source,
    );
    const swapped = find(result.itinerary, 'uffizi');
    expect(swapped).toMatchObject({
      title: 'Accademia',
      time: '09:00',
      durationMinutes: 90,
      verification: 'unverified',
    });
    expect(swapped?.userNotes).toBeUndefined();
    expect(swapped?.leg).toBeUndefined();
  });

  it('keeps a replaced dinner at dinner time', () => {
    const result = apply([
      {
        op: 'replace_activity',
        activityId: 'dinner',
        activity: { title: 'Buca', type: 'food', durationMinutes: 90 },
      },
    ]);
    expect(find(result.itinerary, 'dinner')?.time).toBe('19:30');
  });

  it('cannot replace a locked or blocked activity under respectLocks', () => {
    const source = trip([[act('busy', '09:00', { type: 'blocked' })]]);
    const op: ItineraryOp = { op: 'replace_activity', activityId: 'busy', activity: replacement };
    expect(apply([op], { respectLocks: true }, source).errors).toHaveLength(1);
    expect(apply([op], {}, source).errors).toHaveLength(0);
  });
});

describe('a new price', () => {
  const priced = () =>
    trip([[act('a', '09:00', { estimatedCost: 0, priceDetail: { category: 'free', amount: 0 } })]]);
  const cost = (estimatedCost: number, source = priced()) =>
    find(
      applyOps(source, [{ op: 'update_activity', activityId: 'a', patch: { estimatedCost } }]).itinerary,
      'a',
    );

  it('ends what was said about the old one', () => {
    expect(cost(12)).toMatchObject({ estimatedCost: 12 });
    expect(cost(12)).not.toHaveProperty('priceDetail');
  });

  it('keeps the page to book on', () => {
    const source = priced();
    source.days[0]!.activities[0]!.priceDetail = {
      category: 'free',
      description: 'Free on Sundays',
      bookingLink: 'https://museum.example/tickets',
    };
    expect(cost(12, source)?.priceDetail).toEqual({
      category: 'paid',
      bookingLink: 'https://museum.example/tickets',
    });
  });
});

describe('move_activity', () => {
  it('moves to another day and reschedules both', () => {
    const result = apply([{ op: 'move_activity', activityId: 'uffizi', toDayNumber: 2 }]);
    expect(stops(result.itinerary, 0)).toEqual(['lunch@12:30', 'duomo@14:00', 'dinner@19:30']);
    expect(stops(result.itinerary, 1)).toEqual(['boboli@10:00', 'uffizi@11:15']);
    expect(result.changedDayNumbers).toEqual([1, 2]);
    expect(find(result.itinerary, 'uffizi')?.leg).toBeUndefined();
  });

  it('keeps a moved dinner in the evening', () => {
    const result = apply([{ op: 'move_activity', activityId: 'dinner', toDayNumber: 2 }]);
    expect(stops(result.itinerary, 1)).toEqual(['boboli@10:00', 'dinner@19:30']);
  });

  it('reorders within a day by index', () => {
    const result = apply([{ op: 'move_activity', activityId: 'dinner', toDayNumber: 1, toIndex: 0 }]);
    expect(result.itinerary.days[0]?.activities.map((a) => a.id)).toEqual([
      'dinner',
      'uffizi',
      'lunch',
      'duomo',
    ]);
    const same = apply([{ op: 'move_activity', activityId: 'uffizi', toDayNumber: 1, toIndex: 0 }]);
    expect(same).toMatchObject({ applied: 1, changedDayNumbers: [] });
  });

  it('refuses unknown days and locked activities', () => {
    const result = apply(
      [
        { op: 'move_activity', activityId: 'uffizi', toDayNumber: 5 },
        { op: 'move_activity', activityId: 'duomo', toDayNumber: 2 },
      ],
      { respectLocks: true },
    );
    expect(result.errors).toHaveLength(2);
    expect(result.itinerary).toEqual(base());
  });
});

describe('reorder_day', () => {
  const reorder = (activityIds: string[]): ItineraryOp => ({ op: 'reorder_day', dayNumber: 1, activityIds });

  it('applies the new order and reschedules from the first change', () => {
    const source = trip([[act('a', '09:00'), act('b', '11:00', { durationMinutes: 30 }), act('c', '15:00')]]);
    const result = apply([reorder(['b', 'a', 'c'])], {}, source);
    expect(stops(result.itinerary, 0)).toEqual(['b@09:00', 'a@09:45', 'c@11:00']);
  });

  it('keeps lunch at lunchtime when things around it swap', () => {
    const source = trip([[act('a', '09:00'), act('lunch', '12:30', { type: 'food' }), act('b', '14:00')]]);
    const result = apply([reorder(['b', 'lunch', 'a'])], {}, source);
    expect(stops(result.itinerary, 0)).toEqual(['b@09:00', 'lunch@12:30', 'a@13:45']);
  });

  it('demands a complete permutation', () => {
    for (const ids of [
      ['uffizi'],
      ['uffizi', 'uffizi', 'lunch', 'duomo'],
      ['uffizi', 'lunch', 'duomo', 'boboli'],
    ]) {
      expect(apply([reorder(ids)]).errors).toHaveLength(1);
    }
  });

  it('will not swap two locked activities for the agent', () => {
    const source = trip([
      [act('a', '09:00', { isLocked: true }), act('b', '11:00', { isLocked: true }), act('c', '13:00')],
    ]);
    expect(apply([reorder(['b', 'a', 'c'])], { respectLocks: true }, source).errors).toHaveLength(1);
    expect(apply([reorder(['c', 'a', 'b'])], { respectLocks: true }, source).errors).toHaveLength(0);
  });

  it('ignores a reorder that changes nothing', () => {
    const result = apply([reorder(['uffizi', 'lunch', 'duomo', 'dinner'])]);
    expect(result).toMatchObject({ applied: 1, changedDayNumbers: [] });
    expect(result.itinerary).toEqual(base());
  });

  it('property: never throws and never loses or duplicates activities', () => {
    const next = random(3);
    let current = base();
    const everyId = () => current.days.flatMap((d) => d.activities.map((a) => a.id)).sort();
    const expected = everyId();
    for (let run = 0; run < 300; run++) {
      const dayNumber = next() > 0.5 ? 1 : 2;
      const own = current.days[dayNumber - 1]!.activities.map((a) => a.id);
      const shuffled = [...own].sort(() => next() - 0.5);
      const any = expected[Math.floor(next() * expected.length)]!;
      const ops: ItineraryOp[] = [
        { op: 'reorder_day', dayNumber, activityIds: shuffled },
        {
          op: 'move_activity',
          activityId: any,
          toDayNumber: 1 + Math.floor(next() * 3),
          toIndex: Math.floor(next() * 6),
        },
      ];
      const result = applyOps(current, ops, { respectLocks: next() > 0.5 });
      current = result.itinerary;
      expect(everyId()).toEqual(expected);
      expect(ItinerarySchema.safeParse(current).success).toBe(true);
    }
  });
});

describe('update_trip and update_day', () => {
  it('shifts every date with the start date', () => {
    const result = apply([{ op: 'update_trip', patch: { startDate: '2026-12-31', totalBudget: 500 } }]);
    expect(result.itinerary.days.map((d) => d.date)).toEqual(['2026-12-31', '2027-01-01']);
    expect(result.itinerary.startDate).toBe('2026-12-31');
    expect(result.itinerary.totalBudget).toBe(500);
    expect(result.changedDayNumbers).toEqual([1, 2]);
    expect(stops(result.itinerary, 0)).toEqual(stops(base(), 0));
  });

  it('takes an emptied title away, and nothing when there was none', () => {
    const titled = apply([{ op: 'update_day', dayNumber: 2, patch: { title: 'Oltrarno' } }]).itinerary;
    const emptied = applyOps(titled, [{ op: 'update_day', dayNumber: 2, patch: { title: '', summary: '' } }]);
    expect(emptied.itinerary.days[1]).not.toHaveProperty('title');
    expect(emptied.changedDayNumbers).toEqual([2]);
    const again = applyOps(emptied.itinerary, [
      { op: 'update_day', dayNumber: 2, patch: { title: '', summary: '' } },
    ]);
    expect(again.changedDayNumbers).toEqual([]);
  });

  it('will not move a locked booking to another date for the agent', () => {
    const op: ItineraryOp = { op: 'update_trip', patch: { startDate: '2026-06-01' } };
    expect(apply([op], { respectLocks: true }).errors).toHaveLength(1);
    expect(
      apply([{ op: 'update_trip', patch: { startDate: '2026-05-04' } }], { respectLocks: true }).errors,
    ).toEqual([]);
    expect(apply([{ op: 'update_trip', patch: { startDate: 'next week' } }]).errors).toHaveLength(1);
  });

  it('adds empty days at the end, which later operations can fill', () => {
    const last = base().days.at(-1)!;
    const result = apply([
      { op: 'update_trip', patch: { durationDays: 4 } },
      {
        op: 'add_activity',
        dayNumber: 4,
        activityId: 'g',
        activity: { title: 'Gelato', type: 'food', durationMinutes: 30 },
      },
    ]);
    expect(result.errors).toEqual([]);
    expect(result.itinerary.durationDays).toBe(4);
    expect(result.itinerary.days.slice(0, 2)).toEqual(base().days);
    expect(result.itinerary.days.map((d) => d.dayNumber)).toEqual([1, 2, 3, 4]);
    expect(result.itinerary.days.slice(2).map((d) => d.date)).toEqual([
      addDays(last.date, 1),
      addDays(last.date, 2),
    ]);
    expect(result.itinerary.days[2]!.activities).toEqual([]);
    expect(stops(result.itinerary, 3)).toEqual(['g@09:00']);
    expect(result.changedDayNumbers).toEqual([3, 4]);
  });

  it('cuts the last days off, whatever length the trip claimed to have', () => {
    const { itinerary, errors } = apply(
      [{ op: 'update_trip', patch: { durationDays: 1 } }],
      {},
      {
        ...base(),
        durationDays: 1,
      },
    );
    expect(errors).toEqual([]);
    expect(itinerary.days).toEqual(base().days.slice(0, 1));
    expect(diffItineraries(base(), itinerary).removed).toEqual(['boboli']);
    expect(apply([{ op: 'update_trip', patch: { durationDays: 0 } }]).errors).toHaveLength(1);
    expect(apply([{ op: 'update_trip', patch: { durationDays: 31 } }]).errors).toHaveLength(1);
  });

  it('applies new dates and a new length together or not at all', () => {
    const patch = { startDate: '2026-06-01', durationDays: 3 };
    const { itinerary } = apply([{ op: 'update_trip', patch }]);
    expect(itinerary.days.map((d) => d.date)).toEqual(['2026-06-01', '2026-06-02', '2026-06-03']);

    const source = base();
    source.days[1]!.activities[0]!.isMandatory = true;
    for (const refused of [patch, { title: 'Florence for a day', durationDays: 1 }]) {
      const result = apply([{ op: 'update_trip', patch: refused }], { respectLocks: true }, source);
      expect(result.errors).toHaveLength(1);
      expect(result.itinerary).toBe(source);
    }
  });

  it('merges preferences and updates day headings', () => {
    const source = base();
    source.preferences = { pace: 'relaxed', dietary: ['vegan'] };
    const result = apply(
      [
        { op: 'update_trip', patch: { preferences: { pace: 'packed' } } },
        { op: 'update_day', dayNumber: 2, patch: { title: 'Oltrarno' } },
        { op: 'update_day', dayNumber: 7, patch: { title: 'x' } },
      ],
      {},
      source,
    );
    expect(result.itinerary.preferences).toEqual({ pace: 'packed', dietary: ['vegan'] });
    expect(result.itinerary.days[1]?.title).toBe('Oltrarno');
    expect(result.changedDayNumbers).toEqual([2]);
    expect(result.errors).toHaveLength(1);
  });

  it('changes nothing when the trip already says so', () => {
    const source = { ...base(), totalBudget: 500, travelers: 2 };
    source.preferences = { pace: 'relaxed', dietary: ['vegan'] };
    const { title, startDate, logistics } = source;
    const same: ItineraryOp[] = [
      { op: 'update_trip', patch: { title, startDate, totalBudget: 500, travelers: 2 } },
      { op: 'update_trip', patch: { logistics: structuredClone(logistics) } },
      { op: 'update_trip', patch: { preferences: { dietary: ['vegan'] } } },
      { op: 'update_trip', patch: {} },
    ];
    const result = apply(same, {}, source);
    expect(result.itinerary).toBe(source);
    expect(result.errors).toEqual([]);
    expect(apply([{ op: 'update_trip', patch: { preferences: {} } }]).itinerary.preferences).toBeUndefined();
  });
});

describe('applyOps as a pure reducer', () => {
  it('does not mutate its input and stays clock-free unless given a time', () => {
    const source = base();
    const copy = structuredClone(source);
    const ops: ItineraryOp[] = [{ op: 'remove_activity', activityId: 'lunch' }];
    const result = applyOps(source, ops);
    expect(source).toEqual(copy);
    expect(result.itinerary.updatedAt).toBeUndefined();
    expect(applyOps(source, ops, { now: '2026-01-01T00:00:00Z' }).itinerary.updatedAt).toBe(
      '2026-01-01T00:00:00Z',
    );
    expect(result.itinerary.days[1]).toBe(source.days[1]);
    expect(applyOps(source, [])).toMatchObject({ itinerary: source, applied: 0 });
  });

  it('can leave times alone', () => {
    const result = apply([{ op: 'remove_activity', activityId: 'uffizi' }], { retime: false });
    expect(stops(result.itinerary, 0)).toEqual(['lunch@12:30', 'duomo@14:00', 'dinner@19:30']);
  });

  it('rejects malformed operations instead of throwing', () => {
    const junk = [{ op: 'explode' }, null, { op: 'add_activity', dayNumber: 1, activity: { title: '' } }];
    const result = apply(junk as unknown as ItineraryOp[]);
    expect(result.errors.map((e) => e.index)).toEqual([0, 1, 2]);
  });

  it('lets later operations build on earlier ones', () => {
    const result = apply([
      {
        op: 'add_activity',
        dayNumber: 1,
        activityId: 'n',
        activity: { title: 'New', type: 'culture', durationMinutes: 30 },
      },
      { op: 'move_activity', activityId: 'n', toDayNumber: 2, toIndex: 0 },
      { op: 'update_activity', activityId: 'n', patch: { durationMinutes: 60 } },
    ]);
    expect(result.errors).toEqual([]);
    expect(stops(result.itinerary, 1)).toEqual(['n@10:00', 'boboli@11:15']);
  });
});

describe('describeOps', () => {
  it('writes one readable line per operation', () => {
    expect(
      describeOps(base(), [
        { op: 'remove_activity', activityId: 'uffizi' },
        { op: 'move_activity', activityId: 'boboli', toDayNumber: 1, toIndex: 1 },
        {
          op: 'add_activity',
          dayNumber: 2,
          activity: { title: 'Gelato', type: 'food', time: '16:00', durationMinutes: 20 },
        },
        { op: 'update_activity', activityId: 'dinner', patch: { time: '20:00', durationMinutes: 90 } },
        {
          op: 'replace_activity',
          activityId: 'duomo',
          activity: { title: 'Bargello', type: 'culture', durationMinutes: 60 },
        },
        { op: 'update_trip', patch: { totalBudget: 3000, travelers: 2 } },
        { op: 'update_day', dayNumber: 2, patch: { title: 'Gardens' } },
        { op: 'remove_activity', activityId: 'uffizi' },
      ]),
    ).toEqual([
      'Remove "Uffizi Gallery" from Day 1',
      'Move "Boboli Gardens" to Day 1 after "Lunch at Zeb"',
      'Add "Gelato" to Day 2 at 16:00',
      'Change "Trattoria Mario" on Day 1: start at 20:00, last 1 h 30 min',
      'Replace "Duomo" with "Bargello" on Day 1',
      'Update the trip: budget €3,000, 2 travelers',
      'Rename Day 2 to "Gardens"',
      'Cannot apply: That activity is no longer in the trip.',
    ]);
  });

  it('can name activities created earlier in the same batch', () => {
    const lines = describeOps(base(), [
      {
        op: 'add_activity',
        dayNumber: 2,
        activityId: 'n',
        activity: { title: 'Gelato', type: 'food', durationMinutes: 20 },
      },
      { op: 'reorder_day', dayNumber: 2, activityIds: ['n', 'boboli'] },
    ]);
    expect(lines[1]).toBe('Reorder Day 2: "Gelato", "Boboli Gardens"');
  });
});

describe('diffItineraries', () => {
  it('reports what a change did', () => {
    const before = base();
    const { itinerary: after } = applyOps(before, [
      { op: 'remove_activity', activityId: 'lunch' },
      {
        op: 'add_activity',
        dayNumber: 2,
        activityId: 'g',
        activity: { title: 'Gelato', type: 'food', durationMinutes: 20 },
      },
      { op: 'move_activity', activityId: 'uffizi', toDayNumber: 2 },
    ]);
    const diff = diffItineraries(before, after);
    expect(diff.added).toEqual(['g']);
    expect(diff.removed).toEqual(['lunch']);
    expect(diff.moved).toEqual(['uffizi']);
    expect(diff.retimed).toEqual(['uffizi']);
    expect(diff.titles.lunch).toBe('Lunch at Zeb');
    expect(diff.summary).toBe(
      'Added "Gelato"; removed "Lunch at Zeb"; moved "Uffizi Gallery" on Day 2; new times for "Uffizi Gallery".',
    );
  });

  it('names a new length and new dates', () => {
    const before = base();
    const { itinerary: longer } = applyOps(before, [
      { op: 'update_trip', patch: { durationDays: before.days.length + 1, startDate: '2027-01-04' } },
    ]);
    expect(diffItineraries(before, longer).summary).toBe(`Now ${before.days.length + 1} days; new dates.`);
    const { itinerary: shorter } = applyOps(before, [{ op: 'update_trip', patch: { durationDays: 1 } }]);
    expect(diffItineraries(before, shorter).summary).toMatch(/^Now 1 day; removed /);
  });

  it('matches regenerated activities by title and notices replacements', () => {
    const before = base();
    const after = structuredClone(before);
    after.days[0]!.activities[0]!.id = 'regenerated';
    after.days[0]!.activities[3]!.title = 'Buca Lapi';
    const diff = diffItineraries(before, after);
    expect(diff).toMatchObject({ added: [], removed: [], moved: [], retimed: [], replaced: ['dinner'] });
    expect(diffItineraries(before, before).summary).toBe('No changes to the schedule.');
  });

  it('reports only the activity that was reordered', () => {
    const before = base();
    const after = structuredClone(before);
    const list = after.days[0]!.activities;
    list.push(list.shift()!);
    expect(diffItineraries(before, after).moved).toEqual(['uffizi']);
  });
});

describe('warnings and edits', () => {
  const stale = { code: 'closed' as const, severity: 'error' as const, message: 'closed at 09:00' };
  const rain = { code: 'weather' as const, severity: 'info' as const, message: 'rain' };
  const before = trip([
    [act('a', '09:00', { warnings: [stale, rain] }), act('b', '11:00', { warnings: [stale] })],
  ]);

  it('drops feasibility warnings from activities that changed slot, keeping the others', () => {
    const { itinerary } = applyOps(before, [
      { op: 'update_activity', activityId: 'a', patch: { time: '10:00' } },
    ]);
    const [a] = itinerary.days[0]!.activities;
    expect(a?.warnings).toEqual([rain]);
  });

  it('keeps the doubt about a place at another hour, and drops it with the place', () => {
    const doubt = { code: 'unverified_place' as const, severity: 'warn' as const, message: 'not found' };
    const source = trip([[act('a', '09:00', { warnings: [stale, doubt] })]]);
    const warningsAfter = (op: ItineraryOp) => find(applyOps(source, [op]).itinerary, 'a')?.warnings;
    expect(warningsAfter({ op: 'update_activity', activityId: 'a', patch: { time: '10:00' } })).toEqual([
      doubt,
    ]);
    const place = { provider: 'osm' as const, id: 'node/1' };
    expect(
      warningsAfter({ op: 'update_activity', activityId: 'a', patch: { place, time: '10:00' } }),
    ).toBeUndefined();
  });

  it('keeps them where nothing about the slot changed', () => {
    const { itinerary } = applyOps(before, [
      { op: 'update_activity', activityId: 'a', patch: { userNotes: 'hi' } },
    ]);
    expect(itinerary.days[0]!.activities.map((x) => x.warnings)).toEqual([[stale, rain], [stale]]);
  });

  it('drops all of them, with the weather, when the whole trip moves to other dates', () => {
    const { itinerary } = applyOps(before, [{ op: 'update_trip', patch: { startDate: '2026-07-01' } }]);
    expect(itinerary.days[0]!.activities.map((x) => x.warnings)).toEqual([undefined, undefined]);
  });
});

describe('start date and protected time', () => {
  it('does not move blocked time to other dates under respectLocks', () => {
    const before = trip([[act('busy', '09:00', { type: 'blocked' })]]);
    const result = applyOps(before, [{ op: 'update_trip', patch: { startDate: '2026-07-01' } }], {
      respectLocks: true,
    });
    expect(result.itinerary).toBe(before);
    expect(result.errors).toHaveLength(1);
  });

  it('starts an empty day at the hour the trip prefers', () => {
    const before = trip([[]], { preferences: { dayStart: '10:30' } });
    const { itinerary } = applyOps(before, [
      { op: 'add_activity', dayNumber: 1, activity: { title: 'x', type: 'culture', durationMinutes: 60 } },
    ]);
    expect(itinerary.days[0]!.activities[0]?.time).toBe('10:30');
  });

  it('starts an empty day of arrival once the traveler is there', () => {
    const fill = (time: string, dayNumber: number, dayStart = '08:00') => {
      const source = trip([[], []], {
        preferences: { dayStart },
        logistics: {
          arrival: { type: 'flight', location: 'FLR', time },
          departure: { type: 'flight', location: 'FLR', time: '' },
          accommodation: { name: '', address: '' },
        },
      });
      const add = (activityId: string): ItineraryOp => ({
        op: 'add_activity',
        dayNumber,
        activityId,
        activity: { title: activityId, type: 'culture', durationMinutes: 45 },
      });
      return stops(apply([add('a'), add('b')], {}, source).itinerary, dayNumber - 1);
    };
    expect(fill('14:10', 1)).toEqual(['a@15:10', 'b@16:10']);
    // here before the day begins, not said, or a time that leaves nothing of the day
    for (const time of ['06:30', '', '23:30']) expect(fill(time, 1)[0], time).toBe('a@08:00');
    expect(fill('14:10', 2)[0]).toBe('a@08:00');
  });
});

describe('a change that names only the day', () => {
  const full = () => [
    act('museum', '09:00', { durationMinutes: 105 }),
    act('shops', '14:25', { durationMinutes: 105 }),
    act('church', '16:40', { durationMinutes: 105 }),
    act('dinner', '19:30', { type: 'food', durationMinutes: 75 }),
  ];
  const ids = (itinerary: Itinerary, dayIndex: number) =>
    itinerary.days[dayIndex]!.activities.map((a) => a.id);

  it('moves a stop to its hour or, when the hour is not part of it, to where the day has room', () => {
    const moved = (id: string, time: string, patch: Parameters<typeof act>[2] = {}) => {
      const { itinerary } = applyOps(trip([[act(id, time, patch)], full()]), [
        { op: 'move_activity', activityId: id, toDayNumber: 2 },
      ]);
      return stops(itinerary, 1);
    };
    expect(moved('lunch', '12:45', { type: 'food' })).toContain('lunch@12:45');
    expect(moved('tour', '11:00', { timeChosen: true })).toContain('tour@11:00');
    expect(moved('sunset', '18:30', { tags: ['evening'], durationMinutes: 30 }).at(-2)).toMatch(/^sunset@/);
    expect(moved('bar', '22:00', { type: 'nightlife' }).at(-1)).toBe('bar@22:00');
    // the gallery was planned after dark, or at noon: that was about the other day
    for (const time of ['12:00', '20:30']) expect(moved('gallery', time).at(-1), time).toBe('dinner@19:30');
  });

  it('keeps an hour that the same change asked for', () => {
    const { itinerary } = applyOps(trip([[act('gallery', '15:00')], full()]), [
      { op: 'update_activity', activityId: 'gallery', patch: { time: '11:15' } },
      { op: 'move_activity', activityId: 'gallery', toDayNumber: 2 },
    ]);
    expect(stops(itinerary, 1)).toContain('gallery@11:15');
  });

  it('adds sights ahead of dinner, in the order given, and what belongs after it at the end', () => {
    const add = (activityId: string, type: 'culture' | 'nightlife' | 'transport'): ItineraryOp => ({
      op: 'add_activity',
      dayNumber: 1,
      activityId,
      activity: { title: activityId, type, durationMinutes: 30 },
    });
    const { itinerary } = applyOps(trip([full()]), [
      add('a', 'culture'),
      add('b', 'culture'),
      add('bar', 'nightlife'),
      add('taxi', 'transport'),
    ]);
    expect(ids(itinerary, 0)).toEqual(['museum', 'shops', 'church', 'a', 'b', 'dinner', 'bar', 'taxi']);
  });
});

describe('a stop with an hour of its own that moves to a day that begins later', () => {
  const moved = (target: Activity[], stop: Activity, toIndex?: number) => {
    const op = { op: 'move_activity' as const, activityId: stop.id, toDayNumber: 1 };
    const ops = [{ ...op, ...(toIndex === undefined ? {} : { toIndex }) }];
    return stops(apply(ops, {}, trip([target, [stop]])).itinerary, 0);
  };
  const lunch = act('lunch', '12:45', { type: 'food' });
  const train = act('train', '09:15', { type: 'transport' });

  it('starts at its hour, and the day with it', () => {
    const museum = [act('museum', '10:00')];
    expect(moved(museum, train)).toEqual(['train@09:15', 'museum@10:30']);
    expect(moved(museum, act('tour', '08:00', { timeChosen: true }))).toEqual(['tour@08:00', 'museum@09:15']);
    const dinner = [act('dinner', '19:30', { type: 'food', isLocked: true })];
    expect(moved(dinner, lunch)).toEqual(['lunch@12:45', 'dinner@19:30']);
  });

  it('gives it up when it is dragged ahead of something earlier', () => {
    expect(moved([act('museum', '10:00')], lunch, 0)).toEqual(['lunch@10:00', 'museum@11:15']);
  });
});

describe('a day with plans for the evening only', () => {
  const dinner = (patch: Parameters<typeof act>[2] = {}) =>
    act('dinner', '19:30', { type: 'food', isLocked: true, ...patch });
  const gallery: ItineraryOp = {
    op: 'add_activity',
    dayNumber: 1,
    activityId: 'gallery',
    activity: { title: 'Gallery', type: 'culture', durationMinutes: 90 },
  };
  const on = (source: Itinerary, ...ops: ItineraryOp[]) => stops(apply(ops, {}, source).itinerary, 0);

  it('is free until then for what is added or moved there', () => {
    for (const isLocked of [true, false]) {
      const plan = trip([[dinner({ isLocked })], [act('park', '15:00'), act('late', '20:30')]]);
      for (const op of [gallery, { ...gallery, index: 0 }]) {
        expect(on(plan, op)).toEqual(['gallery@09:00', 'dinner@19:30']);
      }
      for (const activityId of ['park', 'late']) {
        const move = { op: 'move_activity' as const, activityId, toDayNumber: 1 };
        expect(on(plan, move)).toEqual([`${activityId}@09:00`, 'dinner@19:30']);
      }
    }
  });

  it('leaves the evening as it is', () => {
    const plan = trip([[act('walk', '18:15'), dinner()]]);
    expect(on(plan, { ...gallery, index: 0 })).toEqual(['gallery@09:00', 'walk@18:15', 'dinner@19:30']);
  });

  it('is not free ahead of an arrival or a journey', () => {
    for (const type of ['logistics', 'transport'] as const) {
      const plan = trip([[act('late', '18:30', { type }), dinner({ time: '20:30' })]]);
      expect(on(plan, gallery)).toEqual(['late@18:30', 'dinner@20:30', 'gallery@21:45']);
    }
  });

  it('begins when the traveler is there', () => {
    const plan = trip([[dinner()]]);
    plan.logistics.arrival = { type: 'flight', location: 'FCO', time: '14:10' };
    expect(on(plan, gallery)).toEqual(['gallery@15:10', 'dinner@19:30']);
  });

  it('keeps an evening an evening when only its order changes', () => {
    const plan = trip([[dinner({ isLocked: false, durationMinutes: 60 }), act('walk', '21:00')]]);
    const swapped = on(plan, { op: 'reorder_day', dayNumber: 1, activityIds: ['walk', 'dinner'] });
    expect(swapped).toEqual(['walk@19:30', 'dinner@20:45']);
  });
});

describe('a booked table', () => {
  const plan = (church: string) =>
    trip([
      [
        act('church', church, { durationMinutes: 105 }),
        act('dinner', '19:30', { type: 'food', isLocked: true }),
      ],
    ]);
  const add = (source: Itinerary) =>
    stops(
      apply(
        [
          {
            op: 'add_activity',
            dayNumber: 1,
            activityId: 'gallery',
            activity: { title: 'Gallery', type: 'culture', durationMinutes: 90 },
          },
        ],
        {},
        source,
      ).itinerary,
      0,
    );

  it('is not run into by a visit there is no time for', () => {
    expect(add(plan('14:00'))).toEqual(['church@14:00', 'gallery@16:00', 'dinner@19:30']);
    expect(add(plan('16:40'))).toEqual(['church@16:40', 'dinner@19:30', 'gallery@20:45']);
  });
});

describe('nights that run past midnight', () => {
  const evening = () => [act('museum', '10:00'), act('dinner', '20:00', { type: 'food' })];
  const withBar = () => trip([[...evening(), act('bar', '00:30', { type: 'nightlife' })]]);
  const nightcap = { title: 'Nightcap', type: 'nightlife' as const, durationMinutes: 60 };

  it('adds a midnight nightcap at the end without touching the rest of the day', () => {
    const { itinerary } = applyOps(trip([evening()]), [
      { op: 'add_activity', dayNumber: 1, activityId: 'n', activity: { ...nightcap, time: '00:30' } },
    ]);
    expect(stops(itinerary, 0)).toEqual(['museum@10:00', 'dinner@20:00', 'n@00:30']);
  });

  it('delays a bar past midnight without moving it to the morning', () => {
    const source = trip([[...evening(), act('bar', '23:00', { type: 'nightlife' })]]);
    const { itinerary } = applyOps(source, [
      { op: 'update_activity', activityId: 'bar', patch: { time: '00:30' } },
    ]);
    expect(stops(itinerary, 0)).toEqual(['museum@10:00', 'dinner@20:00', 'bar@00:30']);
  });

  it('edits a day that has a late stop without dragging the day into the night', () => {
    const removed = applyOps(withBar(), [{ op: 'remove_activity', activityId: 'museum' }]);
    expect(stops(removed.itinerary, 0)).toEqual(['dinner@20:00', 'bar@00:30']);
    const longer = applyOps(withBar(), [
      { op: 'update_activity', activityId: 'museum', patch: { durationMinutes: 90 } },
    ]);
    expect(stops(longer.itinerary, 0)).toEqual(['museum@10:00', 'dinner@20:00', 'bar@00:30']);
    const later = applyOps(withBar(), [
      { op: 'update_activity', activityId: 'dinner', patch: { time: '20:30' } },
    ]);
    expect(stops(later.itinerary, 0)).toEqual(['museum@10:00', 'dinner@20:30', 'bar@00:30']);
  });

  it('leaves a late bar late when everything before it goes', () => {
    const { itinerary } = applyOps(withBar(), [
      { op: 'remove_activity', activityId: 'museum' },
      { op: 'remove_activity', activityId: 'dinner' },
    ]);
    expect(stops(itinerary, 0)).toEqual(['bar@00:30']);
  });

  it('adds an untimed stop before the late-night one, and a gallery before dinner', () => {
    const add = (activityId: string, type: 'culture' | 'food'): ItineraryOp => ({
      op: 'add_activity',
      dayNumber: 1,
      activityId,
      activity: { title: activityId, type, durationMinutes: 30 },
    });
    const { itinerary } = applyOps(withBar(), [add('gallery', 'culture'), add('gelato', 'food')]);
    expect(stops(itinerary, 0)).toEqual([
      'museum@10:00',
      'gallery@11:15',
      'dinner@20:00',
      'gelato@21:15',
      'bar@00:30',
    ]);
  });

  it('does not pull the day after an early-morning stop that an edit adds', () => {
    const { itinerary } = applyOps(trip([[act('a', '10:00'), act('b', '14:00')]]), [
      {
        op: 'add_activity',
        dayNumber: 1,
        activityId: 'taxi',
        activity: { title: 'Taxi', type: 'logistics', time: '03:00', durationMinutes: 30 },
      },
    ]);
    expect(stops(itinerary, 0)).toEqual(['taxi@03:00', 'a@10:00', 'b@14:00']);
  });
});

describe('edits leave earlier stops alone', () => {
  // Back to back with no legs: the scheduler's default travel time would not fit between them.
  const tight = () => trip([[act('a', '09:00'), act('b', '10:00'), act('c', '11:00')]]);

  it('when something is appended or the last stop grows', () => {
    const appended = applyOps(tight(), [
      {
        op: 'add_activity',
        dayNumber: 1,
        activityId: 'z',
        activity: { title: 'z', type: 'culture', durationMinutes: 30 },
      },
    ]);
    expect(stops(appended.itinerary, 0)).toEqual(['a@09:00', 'b@10:00', 'c@11:00', 'z@12:15']);
    const longer = applyOps(tight(), [
      { op: 'update_activity', activityId: 'c', patch: { durationMinutes: 90 } },
    ]);
    expect(stops(longer.itinerary, 0)).toEqual(['a@09:00', 'b@10:00', 'c@11:00']);
  });

  it('when only the journey onwards changes', () => {
    const source = trip([
      [
        act('p', '09:00'),
        act('a', '10:00', { leg: { options: [option('walk', 30), option('taxi', 5)] } }),
        act('b', '11:30'),
      ],
    ]);
    const { itinerary } = applyOps(source, [
      { op: 'update_activity', activityId: 'a', patch: { selectedTransportOptionId: 'taxi' } },
    ]);
    expect(stops(itinerary, 0)).toEqual(['p@09:00', 'a@10:00', 'b@11:05']);
  });
});

describe('requested start times', () => {
  const source = () => trip([[act('a', '09:00'), act('b', '12:00'), act('c', '15:00')], [act('d', '10:00')]]);
  const early: ItineraryOp = { op: 'update_activity', activityId: 'a', patch: { time: '06:00' } };

  it('leave the day with the activity that is moved or removed', () => {
    for (const then of [
      { op: 'move_activity', activityId: 'a', toDayNumber: 2 },
      { op: 'remove_activity', activityId: 'a' },
    ] satisfies ItineraryOp[]) {
      expect(stops(applyOps(source(), [early, then]).itinerary, 0)).toEqual(['b@12:00', 'c@13:15']);
    }
  });

  it('travel with a moved activity', () => {
    const { itinerary } = applyOps(source(), [
      { op: 'update_activity', activityId: 'b', patch: { time: '20:00' } },
      { op: 'move_activity', activityId: 'b', toDayNumber: 2 },
    ]);
    expect(stops(itinerary, 1)).toEqual(['d@10:00', 'b@20:00']);
  });

  it('are forgotten when the operation is refused', () => {
    const { itinerary, errors } = applyOps(source(), [
      { op: 'remove_activity', activityId: 'a' },
      { op: 'update_activity', activityId: 'c', patch: { time: '15:00', selectedTransportOptionId: 'no' } },
    ]);
    expect(errors).toHaveLength(1);
    expect(stops(itinerary, 0)).toEqual(['b@12:00', 'c@13:15']);
  });

  it('are honoured when they restate the current time', () => {
    for (const restate of [
      { op: 'update_activity', activityId: 'c', patch: { time: '15:00' } },
      {
        op: 'replace_activity',
        activityId: 'c',
        activity: { title: 'C', type: 'culture', durationMinutes: 60, time: '15:00' },
      },
    ] satisfies ItineraryOp[]) {
      const { itinerary } = applyOps(source(), [{ op: 'remove_activity', activityId: 'a' }, restate]);
      expect(stops(itinerary, 0)).toEqual(['b@12:00', 'c@15:00']);
    }
  });
});

describe('ids and places', () => {
  const visit = { title: 'Elsewhere', type: 'culture' as const, durationMinutes: 60 };

  it('treats an activity re-added under a removed id as a new one', () => {
    const source = trip([
      [act('a', '09:00', { leg: leg(option('walk', 5)) }), act('b', '10:15'), act('c', '12:00')],
    ]);
    const { itinerary } = applyOps(source, [
      { op: 'remove_activity', activityId: 'b' },
      { op: 'add_activity', dayNumber: 1, index: 1, activityId: 'b', activity: visit },
    ]);
    expect(find(itinerary, 'a')?.leg).toBeUndefined();
    expect(itinerary.days[0]?.activities.map((a) => a.title)).toEqual(['a', 'Elsewhere', 'c']);
  });

  it('generates an id when the proposed one is blank', () => {
    const { itinerary, errors } = applyOps(
      trip([[]]),
      [{ op: 'add_activity', dayNumber: 1, activityId: '', activity: visit }],
      { newId: () => 'fresh' },
    );
    expect(errors).toEqual([]);
    expect(itinerary.days[0]?.activities[0]?.id).toBe('fresh');
    expect(ItinerarySchema.safeParse(itinerary).success).toBe(true);
  });

  it('keeps a verified place when its missing coordinates are filled in', () => {
    const source = trip([
      [act('a', '09:00', { place: { provider: 'google', id: 'p' }, verification: 'verified' })],
    ]);
    const { itinerary } = applyOps(source, [
      { op: 'update_activity', activityId: 'a', patch: { coordinates: { lat: 1, lng: 2 } } },
    ]);
    expect(find(itinerary, 'a')).toMatchObject({
      place: { provider: 'google', id: 'p' },
      verification: 'verified',
      coordinates: { lat: 1, lng: 2 },
    });
  });

  it('keeps a place that the patch restates alongside new coordinates', () => {
    const place = { provider: 'google' as const, id: 'p' };
    const source = trip([[act('a', '09:00', { place, coordinates: { lat: 1, lng: 1 } })]]);
    const { itinerary } = applyOps(source, [
      { op: 'update_activity', activityId: 'a', patch: { place, coordinates: { lat: 2, lng: 2 } } },
    ]);
    expect(find(itinerary, 'a')?.place).toEqual(place);
  });

  it('sees no change in the same value with its keys in another order', () => {
    const source = trip([[act('a', '09:00', { isLocked: true })]]);
    // As a database that does not preserve key order would hand it back.
    source.days[0]!.activities[0]!.place = { id: 'p', name: 'n', provider: 'google' };
    const result = applyOps(
      source,
      [
        {
          op: 'update_activity',
          activityId: 'a',
          patch: { place: { provider: 'google', id: 'p', name: 'n' } },
        },
      ],
      { respectLocks: true },
    );
    expect(result.errors).toEqual([]);
    expect(result.changedDayNumbers).toEqual([]);
  });
});

describe('previews agree with the edit', () => {
  it('writes amounts and dates the same way whatever the locale of the machine', () => {
    const RealNumber = Intl.NumberFormat;
    const RealDate = Intl.DateTimeFormat;
    vi.spyOn(Intl, 'NumberFormat').mockImplementation(function (locale, options) {
      return new RealNumber(locale ?? 'de-DE', options);
    });
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (locale, options) {
      return new RealDate(locale ?? 'de-DE', options);
    });
    expect(
      describeOps(base(), [{ op: 'update_trip', patch: { totalBudget: 3000, startDate: '2026-06-01' } }]),
    ).toEqual(['Update the trip: start date Mon, Jun 1, budget €3,000']);
  });

  it('reports a new venue even under the same name', () => {
    const source = trip([[act('a', '09:00', { title: 'Lunch', place: { provider: 'google', id: 'one' } })]]);
    const { itinerary } = applyOps(source, [
      { op: 'update_activity', activityId: 'a', patch: { place: { provider: 'google', id: 'two' } } },
    ]);
    expect(diffItineraries(source, itinerary).replaced).toEqual(['a']);
  });

  it('reports a change of dates', () => {
    const { itinerary } = applyOps(base(), [{ op: 'update_trip', patch: { startDate: '2026-07-01' } }]);
    expect(diffItineraries(base(), itinerary).summary).toBe('New dates.');
  });
});

describe('must-do stops and proposals', () => {
  const withMustDo = () =>
    trip([
      [
        act('a', '09:00', { title: 'Sagrada Familia', isMandatory: true }),
        act('b', '12:00', { title: 'Lunch', type: 'food' }),
      ],
      [act('c', '10:00', { title: 'Park' })],
    ]);
  const cafe = { title: 'Cafe', type: 'food' as const, durationMinutes: 30 };

  it('refuses a proposal that removes or replaces a must-do, or clears the flag', () => {
    const ops: ItineraryOp[] = [
      { op: 'remove_activity', activityId: 'a' },
      { op: 'replace_activity', activityId: 'a', activity: cafe },
      { op: 'update_activity', activityId: 'a', patch: { isMandatory: false } },
    ];
    const result = applyOps(withMustDo(), ops, { respectLocks: true });
    expect(result.applied).toBe(0);
    expect(result.errors.map((e) => e.index)).toEqual([0, 1, 2]);
    expect(result.errors[0]!.message).toContain('must-do');
    expect(find(result.itinerary, 'a')).toMatchObject({ title: 'Sagrada Familia', isMandatory: true });
  });

  it('lets a proposal reschedule a must-do and move it to another day', () => {
    const result = applyOps(
      withMustDo(),
      [
        { op: 'update_activity', activityId: 'a', patch: { time: '10:30' } },
        { op: 'move_activity', activityId: 'a', toDayNumber: 2 },
      ],
      { respectLocks: true },
    );
    expect(result.errors).toEqual([]);
    expect(result.itinerary.days[1]!.activities.map((x) => x.id)).toContain('a');
    expect(find(result.itinerary, 'a')!.isMandatory).toBe(true);
  });

  it('leaves the traveler free to remove their own must-do', () => {
    const result = applyOps(withMustDo(), [{ op: 'remove_activity', activityId: 'a' }]);
    expect(result.errors).toEqual([]);
    expect(find(result.itinerary, 'a')).toBeUndefined();
  });
});

describe('the chosen travel mode', () => {
  it('is recorded with the selection so it can outlive the options', () => {
    const source = trip([
      [act('a', '09:00', { leg: leg(option('walk', 20), option('taxi', 6)) }), act('b', '10:00')],
    ]);
    const result = applyOps(source, [
      { op: 'update_activity', activityId: 'a', patch: { selectedTransportOptionId: 'taxi' } },
    ]);
    expect(result.errors).toEqual([]);
    expect(find(result.itinerary, 'a')!.leg).toMatchObject({
      selectedOptionId: 'taxi',
      preferredMode: 'taxi',
    });
    // the input is not touched
    expect(source.days[0]!.activities[0]!.leg).not.toHaveProperty('preferredMode');
  });
});
