import { describe, expect, it } from 'vitest';
import { ImportBookingResponseSchema, type ImportBookingResponse } from '../../../shared/api.ts';
import { applyOps } from '../../../shared/engine/ops.ts';
import { sampleItinerary, START_DATE } from '../../test/msw/fixtures.ts';
import {
  blocksFor,
  bookingOps,
  draftFrom,
  forTrip,
  hasAnything,
  mergeLogistics,
  reviewedResponse,
} from './bookingDraft.ts';

const trip = sampleItinerary();

const response = (value: Partial<ImportBookingResponse>) =>
  ImportBookingResponseSchema.parse({ logistics: {}, kind: 'mixed', found: [], ...value });

const FLIGHT = response({
  logistics: {
    arrival: { type: 'flight', location: 'FLR', time: '10:40', reference: 'AZ 1' },
    accommodation: {
      name: 'Hotel Nuovo',
      address: 'Via Roma 2',
      coordinates: { lat: 43.77, lng: 11.25 },
    },
  },
  items: [
    {
      kind: 'transport',
      role: 'arrival',
      mode: 'flight',
      number: 'AZ 1',
      from: { code: 'FCO' },
      to: { code: 'FLR', name: 'Peretola' },
      departDate: START_DATE,
      departTime: '09:30',
      arriveDate: START_DATE,
      arriveTime: '10:40',
    },
    { kind: 'stay', name: 'Hotel Nuovo', address: 'Via Roma 2', checkIn: START_DATE },
    { kind: 'activity', name: 'Uffizi tour', date: '2026-05-05', time: '15:00' },
    { kind: 'activity', name: 'Cooking class', date: '2026-06-01', time: '15:00' },
    { kind: 'activity', name: 'Open voucher' },
  ],
  bookingReference: 'XK4P2Q',
});

describe('draftFrom', () => {
  it('takes legs from the parts, leaving what was not stated empty', () => {
    const draft = draftFrom(FLIGHT);
    expect(draft.arrival).toEqual({
      type: 'flight',
      location: 'FLR',
      address: 'Peretola',
      time: '10:40',
      reference: 'AZ 1',
      date: START_DATE,
      item: FLIGHT.items?.[0],
    });
    expect(draft.departure.time).toBe('');
    expect(draft.departure.date).toBe('');
    expect(draft.stay).toMatchObject({ name: 'Hotel Nuovo', checkIn: START_DATE, checkOut: '' });
  });

  it('treats empty strings from the server as nothing', () => {
    const empty = response({
      logistics: {
        arrival: { type: 'flight', location: '', time: '' },
        accommodation: { name: '', address: '' },
      },
      destination: '',
    });
    const draft = draftFrom(empty);
    expect(hasAnything(draft)).toBe(false);
    expect(mergeLogistics(trip.logistics, draft, empty)).toEqual(trip.logistics);
    expect(reviewedResponse(draft, empty)).toEqual({ logistics: {}, kind: 'mixed', found: [] });
  });

  it('never invents an arrival date', () => {
    const only = response({
      items: [
        {
          kind: 'transport',
          role: 'arrival',
          mode: 'flight',
          from: {},
          to: { code: 'FLR' },
          departDate: START_DATE,
          departTime: '23:00',
          arriveTime: '00:30',
        },
      ],
    });
    const draft = draftFrom(only);
    expect(draft.arrival.date).toBe('');
    const [block] = blocksFor(trip, draft, undefined);
    expect(block?.activity).toBeUndefined();
    expect(block?.note).toContain('no date');
  });
});

describe('a booking and the days of the trip', () => {
  const [first, second] = trip.days;
  // from the 4th to the 7th of May
  const week = {
    ...trip,
    days: [
      ...trip.days,
      ...['2026-05-06', '2026-05-07'].map((date, i) => ({
        ...second!,
        date,
        dayNumber: i + 3,
        activities: [],
      })),
    ],
  };
  type Leg = Extract<NonNullable<ImportBookingResponse['items']>[number], { kind: 'transport' }>;
  const leg = (value: Partial<Leg>): Leg => ({
    kind: 'transport',
    mode: 'train',
    number: 'RV 1',
    from: { name: 'Firenze SMN' },
    to: { name: 'Siena' },
    ...value,
  });
  const arriving = (
    departDate: string,
    departTime: string,
    arriveDate: string | undefined,
    arriveTime: string,
  ) => leg({ role: 'arrival', departDate, departTime, arriveDate, arriveTime });

  function apply(items: ImportBookingResponse['items'], logistics: ImportBookingResponse['logistics'] = {}) {
    const answer = response({ items, logistics });
    const draft = forTrip(draftFrom(answer), week);
    const asked = (role: 'arrival' | 'departure') => ({ ...draft, [role]: { ...draft[role], anyDay: true } });
    const result = (chosen = draft) =>
      applyOps(week, bookingOps(week, chosen, answer, [])).itinerary.logistics;
    return { draft, after: result(), anyway: (role: 'arrival' | 'departure') => result(asked(role)) };
  }

  it('keeps a ride in the middle of the trip apart from its arrival and departure', () => {
    const { draft, after, anyway } = apply([
      arriving('2026-05-06', '09:05', '2026-05-06', '10:35'),
      leg({ role: 'departure', from: { name: 'Siena' }, departDate: '2026-05-06', departTime: '18:10' }),
    ]);
    expect(after).toEqual(week.logistics);
    expect(blocksFor(week, draft, undefined).map((b) => [b.label, b.dayNumber, b.on])).toEqual([
      ['Train RV 1 arrives at Siena', 3, true],
      ['Train RV 1 leaves from Siena', 3, true],
    ]);
    expect(anyway('arrival').arrival).toMatchObject({ location: 'Siena', time: '10:35', reference: 'RV 1' });
  });

  it('keeps the flights of another trip out', () => {
    const { after } = apply([
      arriving('2026-06-20', '09:00', '2026-06-20', '11:00'),
      leg({ role: 'departure', departDate: '2026-06-27', departTime: '18:00' }),
    ]);
    expect(after).toEqual(week.logistics);
  });

  it('takes a single ticket for the last day as the way home', () => {
    const home = { ...arriving('2026-05-07', '18:00', '2026-05-07', '19:30'), to: { name: 'Roma' } };
    expect(apply([home]).after).toMatchObject({
      arrival: week.logistics.arrival,
      departure: { type: 'train', location: 'Firenze SMN', time: '18:00', reference: 'RV 1' },
    });

    const onwards = arriving('2026-05-07', '20:00', '2026-05-07', '23:00');
    const { draft } = apply([
      leg({ departDate: '2026-05-07', departTime: '18:00', to: { name: 'Bologna' } }),
      { ...onwards, from: { name: 'Bologna' } },
    ]);
    expect(draft.departure).toMatchObject({ location: 'Firenze SMN', time: '18:00' });
    expect(draft.arrival.location).toBe('');
    expect(draft.otherLegs.map(({ from }) => from.name)).toEqual(['Bologna']);
  });

  it.each([
    ['the evening before', '2026-05-03', '20:00', '2026-05-03', '22:00'],
    ['a night on the way', first!.date, '22:00', '2026-05-05', '07:00'],
    ['a landing without a date, the morning after', first!.date, '22:00', undefined, '07:00'],
  ])('takes over where, but not when, for %s', (_, from, at, to, lands) => {
    const { arrival } = apply([arriving(from, at, to, lands)]).after;
    expect(arrival).toMatchObject({ location: 'Siena', reference: 'RV 1' });
    expect(arrival.time).not.toBe(lands);
  });

  it('takes over the time of a landing without a date that has to be the first day', () => {
    const { arrival } = apply([arriving('2026-05-03', '22:00', undefined, '07:00')]).after;
    expect(arrival.time).toBe('07:00');
  });

  it('goes by the day it leaves where a ticket says nothing of the landing', () => {
    const pass = (departDate: string) =>
      apply([leg({ role: 'arrival', departDate, departTime: '09:05' })]).after;
    expect(pass('2026-06-20')).toEqual(week.logistics);
    expect(pass('2025-05-04')).toEqual(week.logistics);
    expect(pass('2026-05-04').arrival).toMatchObject({ location: 'Siena', reference: 'RV 1' });
    expect(pass('2026-05-03').arrival).toMatchObject({ location: 'Siena', reference: 'RV 1' });
  });

  it('leaves out a stay of another time that states only its first night', () => {
    const from = (checkIn: string) =>
      apply([{ kind: 'stay', name: 'Hotel Nuovo', checkIn }], { accommodation: { name: 'Hotel Nuovo' } })
        .after;
    expect(from('2026-03-01')).toEqual(week.logistics);
    expect(from('2026-06-01')).toEqual(week.logistics);
    for (const day of ['2026-05-03', '2026-05-04', '2026-05-06']) {
      expect(from(day).accommodation.name).toBe('Hotel Nuovo');
    }
  });

  it('shows the dates of the stay it fills in, and leaves out one of another time', () => {
    const airport = {
      kind: 'stay',
      name: 'Airport Inn',
      checkIn: '2026-05-03',
      checkOut: '2026-05-04',
    } as const;
    const nuovo = {
      kind: 'stay',
      name: 'Hotel Nuovo',
      checkIn: '2026-05-04',
      checkOut: '2026-05-07',
    } as const;
    const { draft, after } = apply([airport, nuovo], { accommodation: { name: 'Hotel Nuovo' } });
    expect(draft.stay).toMatchObject({ checkIn: '2026-05-04', checkOut: '2026-05-07' });
    expect(draft.stays).toEqual([airport, nuovo]);
    expect(after.accommodation.name).toBe('Hotel Nuovo');

    for (const other of [airport, { ...nuovo, checkIn: '2026-06-01', checkOut: '2026-06-03' }]) {
      const { after } = apply([other], { accommodation: { name: other.name } });
      expect(after).toEqual(week.logistics);
    }
  });
});

describe('mergeLogistics', () => {
  it('keeps what an empty field leaves alone', () => {
    const draft = draftFrom(
      response({ logistics: { arrival: { type: 'flight', location: '', time: '10:45' } } }),
    );
    expect(mergeLogistics(trip.logistics, draft, response({})).arrival).toEqual({
      type: 'flight',
      location: 'Firenze SMN',
      time: '10:45',
    });
  });

  it('drops the old details of a different station or hotel', () => {
    const current = {
      ...trip.logistics,
      arrival: {
        type: 'train' as const,
        location: 'Firenze SMN',
        time: '08:00',
        reference: 'OLD',
        coordinates: { lat: 1, lng: 1 },
      },
      accommodation: {
        name: 'Hotel Arno',
        address: 'Lungarno 1',
        coordinates: { lat: 1, lng: 1 },
        place: { provider: 'mock' as const, id: 'a' },
      },
    };
    const draft = draftFrom(response({ logistics: { arrival: { type: 'flight', location: 'FLR' } } }));
    draft.stay.name = 'Hotel Nuovo';
    const merged = mergeLogistics(current, draft, response({}));
    expect(merged.arrival).toEqual({ type: 'flight', location: 'FLR', time: '' });
    expect(merged.accommodation).toEqual({ name: 'Hotel Nuovo', address: '' });
  });

  it('keeps the position the server found only for the words it was found with', () => {
    const draft = draftFrom(FLIGHT);
    expect(mergeLogistics(trip.logistics, draft, FLIGHT).accommodation.coordinates).toEqual({
      lat: 43.77,
      lng: 11.25,
    });
    draft.stay.name = 'A different hotel';
    expect(mergeLogistics(trip.logistics, draft, FLIGHT).accommodation).not.toHaveProperty('coordinates');
  });
});

describe('blocks and operations', () => {
  const draft = draftFrom(FLIGHT);
  const blocks = blocksFor(trip, draft, 'XK4P2Q');

  it('blocks only what has a stated date and time inside the trip', () => {
    expect(blocks.map((b) => [b.label, b.dayNumber, b.on])).toEqual([
      ['Flight AZ 1 arrives at FLR', 1, true],
      ['Uffizi tour', 2, true],
      ['Cooking class', undefined, false],
      ['Open voucher', undefined, false],
    ]);
    expect(blocks[2]?.note).toContain('outside the trip');
    expect(blocks[0]?.activity).toMatchObject({
      type: 'logistics',
      time: '10:40',
      isLocked: true,
      userNotes: 'Booking reference XK4P2Q',
    });
  });

  it('writes logistics and locked stops in one batch the engine accepts', () => {
    const ops = bookingOps(
      trip,
      draft,
      FLIGHT,
      blocks.filter((b) => b.on),
    );
    expect(ops.map((op) => op.op)).toEqual(['update_trip', 'add_activity', 'add_activity']);
    const result = applyOps(trip, ops);
    expect(result.errors).toEqual([]);
    expect(result.itinerary.logistics.arrival).toMatchObject({ location: 'FLR', time: '10:40' });
    const landing = result.itinerary.days[0]?.activities.find((a) => a.title.includes('arrives at FLR'));
    expect(landing).toMatchObject({ time: '10:40', isLocked: true });
  });

  it('keeps a time dated another day off the trip unless the traveler says otherwise', () => {
    // the trip ends on the 5th; this flight leaves the morning after
    const late = response({
      logistics: { departure: { type: 'flight', location: 'FLR', time: '10:15', reference: 'AZ 2' } },
      items: [
        {
          kind: 'transport',
          role: 'departure',
          mode: 'flight',
          number: 'AZ 2',
          from: { code: 'FLR' },
          to: { code: 'FCO' },
          departDate: '2026-05-06',
          departTime: '10:15',
        },
      ],
    });
    const draft = draftFrom(late);
    const after = applyOps(trip, bookingOps(trip, draft, late, [])).itinerary;
    expect(after.logistics.departure).toMatchObject({ location: 'FLR', reference: 'AZ 2' });
    expect(after.logistics.departure.time).not.toBe('10:15');

    const anyway = { ...draft, departure: { ...draft.departure, anyDay: true } };
    const forced = applyOps(trip, bookingOps(trip, anyway, late, [])).itinerary;
    expect(forced.logistics.departure.time).toBe('10:15');
  });

  it('does not suggest a block the plan already has', () => {
    const applied = applyOps(
      trip,
      bookingOps(
        trip,
        draft,
        FLIGHT,
        blocks.filter((b) => b.on),
      ),
    ).itinerary;
    expect(blocksFor(applied, draft, 'XK4P2Q').filter((b) => b.on)).toEqual([]);
    expect(bookingOps(applied, draft, FLIGHT, [])).toEqual([]);
  });

  it('gives trip setup the reviewed values with nothing empty in them', () => {
    const edited = draftFrom(FLIGHT);
    edited.arrival.time = '';
    edited.stay.address = '';
    expect(reviewedResponse(edited, FLIGHT).logistics).toEqual({
      arrival: { type: 'flight', location: 'FLR', address: 'Peretola', reference: 'AZ 1' },
      accommodation: { name: 'Hotel Nuovo' },
    });
  });
});
