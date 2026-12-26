/** The facts of a planned trip as a form, and what saving that form does to the trip. */

import { isValidDate } from '../../../shared/engine/time.ts';
import type { ItineraryOp } from '../../../shared/ops.ts';
import type { Activity, Itinerary, TripLogistics } from '../../../shared/schemas.ts';
import { isEqual } from '../../lib/trip/itinerary.ts';
import { countLabel, paidFor } from '../../lib/trip/labels.ts';
import { accommodation, transfer, type DraftStay, type DraftTransfer } from './model.ts';

export interface TripDetails {
  startDate: string;
  days: number;
  travelers: number;
  arrival: DraftTransfer;
  departure: DraftTransfer;
  stay: DraftStay;
}

export function detailsOf(trip: Itinerary): TripDetails {
  const { arrival, departure, accommodation: stay } = trip.logistics;
  return {
    startDate: trip.startDate ?? trip.days[0]?.date ?? '',
    days: trip.days.length,
    travelers: trip.travelers ?? 1,
    arrival,
    departure,
    stay: { ...stay, booked: true },
  };
}

export const datesProblem = ({ startDate }: TripDetails): string | undefined =>
  isValidDate(startDate) ? undefined : 'Pick the first day of the trip.';

type TripPatch = Extract<ItineraryOp, { op: 'update_trip' }>['patch'];

/**
 * What the traveler changed in the form since it was filled with `before`, as one edit. Everything
 * else is left out: the trip itself may have changed meanwhile. `null` when nothing was changed.
 */
export function changesTo(trip: Itinerary, before: TripDetails, after: TripDetails): TripPatch | null {
  const patch: TripPatch = {
    ...(after.startDate === before.startDate ? {} : { startDate: after.startDate }),
    ...(after.days === before.days ? {} : { durationDays: after.days }),
    ...(after.travelers === before.travelers ? {} : { travelers: after.travelers }),
  };
  const logistics: Partial<TripLogistics> = {};
  for (const leg of ['arrival', 'departure'] as const) {
    if (!isEqual(transfer(before[leg]), transfer(after[leg]))) logistics[leg] = transfer(after[leg]);
  }
  if (!isEqual(accommodation(before.stay), accommodation(after.stay))) {
    logistics.accommodation = accommodation(after.stay);
  }
  if (Object.keys(logistics).length > 0) patch.logistics = { ...trip.logistics, ...logistics };
  if (patch.durationDays !== undefined) {
    // "3 days in Rome" is no name for a trip of four
    const title = trip.title?.replace(/^\d+ days?(?= )/, (days) =>
      Number.parseInt(days, 10) === trip.days.length ? countLabel(after.days, 'day') : days,
    );
    if (title !== undefined && title !== trip.title) patch.title = title;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

const daysLabel = (first: number, last: number) =>
  first === last ? `Day ${first}` : `Days ${first} to ${last}`;

const isPinned = (a: Activity) => a.isLocked || a.isMandatory === true || a.type === 'blocked';

/** What saving does to the plan, in plain words, for the traveler to read before they save. */
export function consequences(trip: Itinerary, before: TripDetails, after: TripDetails): string[] {
  const notes: string[] = [];
  const numbers = trip.days.map((d) => d.dayNumber);
  const last = numbers.at(-1) ?? 0;
  const kept = after.days === before.days ? trip.days : trip.days.slice(0, after.days);
  const lost = trip.days.slice(kept.length);

  if (lost.length > 0) {
    const stops = lost.flatMap((d) => d.activities);
    const pinned = stops.filter(isPinned).length;
    const with_ = stops.length > 0 ? ` with ${countLabel(stops.length, 'stop')}` : '';
    const among = pinned > 0 ? `, ${pinned} of them locked or a must-do` : '';
    notes.push(`${daysLabel(lost[0]!.dayNumber, last)} will be removed${with_}${among}.`);
    const paid = paidFor(stops, trip.currency);
    if (paid) notes.push(`${paid} for ${stops.length === 1 ? 'it' : 'them'} will no longer be counted.`);
  } else if (after.days !== before.days && after.days > trip.days.length) {
    const added = after.days - trip.days.length;
    notes.push(
      `${daysLabel(last + 1, last + added)} will be added at the end, empty. Add stops yourself, re-plan the day, or ask the assistant.`,
    );
  }

  if (after.startDate !== before.startDate && isValidDate(after.startDate)) {
    const locked = kept.flatMap((d) => d.activities).filter((a) => a.isLocked || a.type === 'blocked').length;
    notes.push(
      `Every stop keeps its day and time and moves to the new dates.${
        locked > 0 ? ` That includes ${countLabel(locked, 'locked stop')}: check your bookings.` : ''
      }`,
    );
  }
  return notes;
}
