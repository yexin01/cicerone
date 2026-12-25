import { describe, expect, it } from 'vitest';
import { ImportBookingResponseSchema, type ImportBookingResponse } from '../../../shared/api.ts';
import { applyOps } from '../../../shared/engine/ops.ts';
import { sampleItinerary, START_DATE } from '../../test/msw/fixtures.ts';
import {
  blocksFor,
  bookingOps,
  draftFrom,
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
