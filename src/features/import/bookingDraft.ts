/**
 * A read confirmation as an editable form, and what applying it does to a trip. Nothing is filled
 * in that the document did not state: empty stays empty, and an empty field changes nothing.
 */

import { addDays, diffDays, formatDate } from '../../../shared/engine/time.ts';
import type { ImportBookingItem, ImportBookingResponse } from '../../../shared/api.ts';
import type { ItineraryOp, NewActivity } from '../../../shared/ops.ts';
import type { Itinerary, TransferType, TripLogistics } from '../../../shared/schemas.ts';

export type TransportItem = Extract<ImportBookingItem, { kind: 'transport' }>;
export type StayItem = Extract<ImportBookingItem, { kind: 'stay' }>;
export type ExtraItem = Extract<ImportBookingItem, { kind: 'activity' | 'rental' }>;
export type Role = 'arrival' | 'departure';

export interface LegForm {
  type: TransferType | '';
  location: string;
  address: string;
  time: string;
  reference: string;
  /** The day it lands or leaves, when the document says. Never typed, never guessed. */
  date: string;
  /** What it was read from. */
  item?: TransportItem;
  /** The traveler wants it on the trip although it is dated another day. */
  anyDay?: boolean;
}

export interface StayForm {
  name: string;
  address: string;
  checkIn: string;
  checkOut: string;
  /** What it was read from. */
  item?: StayItem;
  /** The traveler wants it although its nights are not those of the trip. */
  anyDay?: boolean;
}

export interface BookingDraft {
  arrival: LegForm;
  departure: LegForm;
  stay: StayForm;
  /** All stays of the booking. A trip holds one. */
  stays: StayItem[];
  /** Legs that are neither the arrival nor the departure, such as the first half of a connection. */
  otherLegs: TransportItem[];
  extras: ExtraItem[];
  /** Warnings the reading itself came with. */
  cautions: string[];
}

const EMPTY_LEG: LegForm = { type: '', location: '', address: '', time: '', reference: '', date: '' };
const EMPTY_STAY: StayForm = { name: '', address: '', checkIn: '', checkOut: '' };

/** `""` and missing are the same thing: not stated. */
const said = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const spotOf = (spot: TransportItem['from']) => said(spot.code) || said(spot.name) || said(spot.city);

export function legFrom(item: TransportItem, role: Role): LegForm {
  const spot = role === 'arrival' ? item.to : item.from;
  return {
    type: item.mode === 'ferry' ? '' : item.mode,
    location: spotOf(spot),
    address: said(spot.code) ? said(spot.name) : '',
    time: said(role === 'arrival' ? item.arriveTime : item.departTime),
    reference: said(item.number),
    date: said(role === 'arrival' ? item.arriveDate : item.departDate),
    item,
  };
}

export function stayFrom(item: StayItem): StayForm {
  const { name, address, checkIn, checkOut } = item;
  return { name: said(name), address: said(address), checkIn: said(checkIn), checkOut: said(checkOut), item };
}

function legFromLogistics(found: ImportBookingResponse['logistics']['arrival']): LegForm {
  if (!found) return EMPTY_LEG;
  const location = said(found.location);
  const time = said(found.time);
  const reference = said(found.reference);
  // the type alone is not a finding
  if (!location && !time && !reference && !said(found.address)) return EMPTY_LEG;
  return { ...EMPTY_LEG, type: found.type ?? '', location, time, reference, address: said(found.address) };
}

export function draftFrom(response: ImportBookingResponse): BookingDraft {
  const items = response.items ?? [];
  const legs = items.filter((item): item is TransportItem => item.kind === 'transport');
  const arriving = legs.find((leg) => leg.role === 'arrival');
  const leaving = legs.find((leg) => leg.role === 'departure');
  const stays = items.filter((item): item is StayItem => item.kind === 'stay');
  const { name, address } = response.logistics.accommodation ?? {};
  const stay = { name: said(name), address: said(address), checkIn: '', checkOut: '' };
  // the first stay may be a night at the airport on the way, with dates of its own
  const stayItem = stays.find((item) => said(item.name) === stay.name && said(item.address) === stay.address);
  return {
    arrival: arriving ? legFrom(arriving, 'arrival') : legFromLogistics(response.logistics.arrival),
    departure: leaving ? legFrom(leaving, 'departure') : legFromLogistics(response.logistics.departure),
    stay: stayItem ? stayFrom(stayItem) : stay,
    stays: stays.filter((item) => said(item.name) || said(item.address)),
    otherLegs: legs.filter((leg) => !leg.role),
    extras: items.filter((item): item is ExtraItem => item.kind === 'activity' || item.kind === 'rental'),
    cautions: response.cautions ?? [],
  };
}

export const hasLeg = (leg: LegForm) => Boolean(leg.location || leg.time || leg.reference || leg.address);
export const hasStay = (stay: StayForm) => Boolean(stay.name || stay.address);

export const hasAnything = (draft: BookingDraft) =>
  hasLeg(draft.arrival) ||
  hasLeg(draft.departure) ||
  hasStay(draft.stay) ||
  draft.otherLegs.length > 0 ||
  draft.extras.length > 0;

/* Applying ------------------------------------------------------------------------------------ */

export const differs = (next: string, current: string | undefined) =>
  next.trim() !== '' && next.trim().toLocaleLowerCase() !== (current ?? '').trim().toLocaleLowerCase();

type Transfer = TripLogistics['arrival'];

function mergeLeg(current: Transfer, form: LegForm): Transfer {
  if (!hasLeg(form)) return current;
  // a different airport or station is a different journey: none of the old details belong to it
  const another = differs(form.location, current.location) && current.location !== '';
  const base: Transfer = another ? { type: current.type, location: '', time: '' } : current;
  return {
    ...base,
    ...(form.type ? { type: form.type } : {}),
    ...(form.location ? { location: form.location.trim() } : {}),
    ...(form.time ? { time: form.time } : {}),
    ...(form.address ? { address: form.address.trim() } : {}),
    ...(form.reference ? { reference: form.reference.trim() } : {}),
  };
}

type Stay = TripLogistics['accommodation'];

function mergeStay(
  current: Stay,
  form: StayForm,
  found: ImportBookingResponse['logistics']['accommodation'],
): Stay {
  if (!hasStay(form)) return current;
  const another = differs(form.name, current.name) && current.name !== '';
  const moved = another || (differs(form.address, current.address) && current.address !== '');
  const base: Stay = another
    ? { name: '', address: '' }
    : moved
      ? { name: current.name, address: current.address }
      : current;
  // where the server placed it only counts if the traveler left the words it was found with
  const unedited = form.name === said(found?.name) && form.address === said(found?.address);
  return {
    ...base,
    ...(form.name ? { name: form.name.trim() } : {}),
    ...(form.address ? { address: form.address.trim() } : {}),
    ...(unedited && found?.coordinates ? { coordinates: found.coordinates } : {}),
    ...(unedited && found?.place ? { place: found.place } : {}),
  };
}

export function mergeLogistics(
  current: TripLogistics,
  draft: BookingDraft,
  response: ImportBookingResponse,
): TripLogistics {
  return {
    arrival: mergeLeg(current.arrival, draft.arrival),
    departure: mergeLeg(current.departure, draft.departure),
    accommodation: mergeStay(current.accommodation, draft.stay, response.logistics.accommodation),
  };
}

/* On this trip --------------------------------------------------------------------------------- */

/** A trip holds an arrival for its first day and a departure for its last one, both without a date. */
export const dayOf = (trip: Itinerary, role: Role): string | undefined =>
  (role === 'arrival' ? trip.days[0] : trip.days.at(-1))?.date;

/**
 * `close`: the evening before the trip, the morning after it, or a night on the way. `apart`: some
 * other journey, such as a train ride in the middle of the trip or a flight of another one.
 */
export type Fit = 'same' | 'close' | 'apart';

/**
 * The day it lands, or the first one it can. Many a ticket or boarding pass prints only when it leaves,
 * and one that lands earlier in the day than it left does so on another day.
 */
function landingDay({ date, item }: LegForm): string {
  const { departDate, departTime, arriveTime } = item ?? {};
  if (date || !departDate) return date;
  return departTime && arriveTime && arriveTime < departTime ? addDays(departDate, 1) : departDate;
}

export function fitOf(trip: Itinerary, role: Role, leg: LegForm): Fit {
  const day = dayOf(trip, role);
  const on = role === 'arrival' ? landingDay(leg) : leg.date;
  if (!on || !day || on === day) return 'same';
  const { departDate, arriveDate } = leg.item ?? {};
  const late = diffDays(day, on);
  const onTheWay =
    role === 'arrival'
      ? late === -1 || (late > 0 && late <= 2 && departDate !== undefined && departDate <= day)
      : late === 1 || (late < 0 && late >= -2 && arriveDate !== undefined && arriveDate >= day);
  return onTheWay ? 'close' : 'apart';
}

/** Whether none of its nights is one of the trip's, counting the one after the last day. */
export function isAnotherStay(trip: Itinerary, { checkIn, checkOut }: StayForm): boolean {
  const [first, last] = [dayOf(trip, 'arrival'), dayOf(trip, 'departure')];
  if (!first || !last) return false;
  // without its end, it can be the trip's from the evening before on
  const over = checkOut ? checkOut <= first : checkIn !== '' && checkIn < addDays(first, -1);
  return over || checkIn > last;
}

/** A single ticket is read as the way there. Dated the end of the trip, it is the way home. */
export function forTrip(draft: BookingDraft, trip: Itinerary | undefined): BookingDraft {
  const { arrival, departure, otherLegs } = draft;
  const { item } = arrival;
  if (!trip || !item || hasLeg(departure) || fitOf(trip, 'arrival', arrival) !== 'apart') return draft;
  // with a change on the way, it is the first leg that leaves
  const [first = item, ...rest] = otherLegs;
  const home = legFrom(first, 'departure');
  if (fitOf(trip, 'departure', home) === 'apart') return draft;
  const others = first === item ? [] : [...rest, item];
  return { ...draft, arrival: EMPTY_LEG, departure: home, otherLegs: others };
}

/** What of the booking the trip takes over: nothing that is dated another time, unless asked to. */
function taken(trip: Itinerary, draft: BookingDraft): BookingDraft {
  const leg = (role: Role): LegForm => {
    const form = draft[role];
    const fit = form.anyDay ? 'same' : fitOf(trip, role, form);
    return fit === 'same' ? form : fit === 'close' ? { ...form, time: '' } : EMPTY_LEG;
  };
  const stay = draft.stay.anyDay || !isAnotherStay(trip, draft.stay) ? draft.stay : EMPTY_STAY;
  return { ...draft, arrival: leg('arrival'), departure: leg('departure'), stay };
}

/* Blocks in the plan -------------------------------------------------------------------------- */

export interface Block {
  key: string;
  /** "Flight AZ 611 lands at FCO" */
  label: string;
  /** Present when it can go on a day of this trip. */
  dayNumber?: number;
  time?: string;
  activity?: NewActivity;
  /** Why it cannot be added, or what was assumed. */
  note?: string;
  /** Ticked unless the plan already seems to have it. */
  on: boolean;
}

const MINUTES = { travel: 30, booked: 60 };
const MODES: Record<TransferType, string> = { flight: 'Flight', train: 'Train', bus: 'Bus', car: 'Drive' };

export const spokenDate = (date: string) =>
  formatDate(date, undefined, { weekday: 'short', day: 'numeric', month: 'short' });

function block(
  trip: Itinerary,
  key: string,
  title: string,
  date: string,
  time: string,
  type: 'logistics' | 'blocked',
  minutes: number,
  notes: string,
): Block {
  const base: Block = { key, label: title, on: false };
  if (!date) return { ...base, note: 'The booking states no date, so it is not put on a day.' };
  if (!time) return { ...base, note: 'The booking states no time, so it is not put on a day.' };
  const day = trip.days.find((d) => d.date === date);
  if (!day) return { ...base, note: `${spokenDate(date)} is outside the trip’s dates.` };
  const planned = day.activities.some(
    (a) => a.title === title || ((a.type === 'logistics' || a.type === 'blocked') && a.time === time),
  );
  return {
    ...base,
    dayNumber: day.dayNumber,
    time,
    on: !planned,
    ...(planned ? { note: 'The plan already has something like this.' } : {}),
    activity: {
      title: title.slice(0, 200),
      type,
      time,
      durationMinutes: minutes,
      isLocked: true,
      ...(notes ? { userNotes: notes } : {}),
    },
  };
}

function travelTitle(leg: LegForm, verb: string, preposition: string): string {
  const what = [leg.type ? MODES[leg.type] : 'Journey', leg.reference].filter(Boolean).join(' ');
  return [what, verb, leg.location && `${preposition} ${leg.location}`].filter(Boolean).join(' ');
}

export function blocksFor(trip: Itinerary, draft: BookingDraft, reference: string | undefined): Block[] {
  const notes = reference ? `Booking reference ${reference}` : '';
  const blocks: Block[] = [];
  const { arrival, departure } = draft;
  if (hasLeg(arrival)) {
    const title = travelTitle(arrival, 'arrives', 'at');
    blocks.push(
      block(trip, 'arrival', title, arrival.date, arrival.time, 'logistics', MINUTES.travel, notes),
    );
  }
  if (hasLeg(departure)) {
    const title = travelTitle(departure, 'leaves', 'from');
    blocks.push(
      block(trip, 'departure', title, departure.date, departure.time, 'logistics', MINUTES.travel, notes),
    );
  }
  draft.extras.forEach((item, index) => {
    if (item.kind !== 'activity') return;
    const made = block(
      trip,
      `activity-${index}`,
      item.name,
      said(item.date),
      said(item.time),
      'blocked',
      MINUTES.booked,
      notes,
    );
    blocks.push(
      made.activity && !made.note
        ? { ...made, note: 'The length is not stated; one hour is set aside.' }
        : made,
    );
  });
  return blocks;
}

export function bookingOps(
  trip: Itinerary,
  draft: BookingDraft,
  response: ImportBookingResponse,
  chosen: readonly Block[],
): ItineraryOp[] {
  const logistics = mergeLogistics(trip.logistics, taken(trip, draft), response);
  const ops: ItineraryOp[] = [];
  if (JSON.stringify(logistics) !== JSON.stringify(trip.logistics)) {
    ops.push({ op: 'update_trip', patch: { logistics } });
  }
  for (const { dayNumber, activity } of chosen) {
    if (dayNumber !== undefined && activity) ops.push({ op: 'add_activity', dayNumber, activity });
  }
  return ops;
}

/** The reviewed values in the shape of the response, with nothing empty in it. For trip setup. */
export function reviewedResponse(
  draft: BookingDraft,
  response: ImportBookingResponse,
): ImportBookingResponse {
  const leg = (form: LegForm) =>
    hasLeg(form)
      ? {
          ...(form.type ? { type: form.type } : {}),
          ...(form.location ? { location: form.location.trim() } : {}),
          ...(form.time ? { time: form.time } : {}),
          ...(form.address ? { address: form.address.trim() } : {}),
          ...(form.reference ? { reference: form.reference.trim() } : {}),
        }
      : undefined;
  const found = response.logistics.accommodation;
  const unedited = draft.stay.name === said(found?.name) && draft.stay.address === said(found?.address);
  const arrival = leg(draft.arrival);
  const departure = leg(draft.departure);
  const accommodation = hasStay(draft.stay)
    ? {
        ...(draft.stay.name ? { name: draft.stay.name.trim() } : {}),
        ...(draft.stay.address ? { address: draft.stay.address.trim() } : {}),
        ...(unedited && found?.coordinates ? { coordinates: found.coordinates } : {}),
        ...(unedited && found?.place ? { place: found.place } : {}),
      }
    : undefined;
  const reviewed: ImportBookingResponse = {
    ...response,
    logistics: {
      ...(arrival ? { arrival } : {}),
      ...(departure ? { departure } : {}),
      ...(accommodation ? { accommodation } : {}),
    },
  };
  if (!said(reviewed.destination)) delete reviewed.destination;
  return reviewed;
}
