/** What a booking confirmation adds to the draft. Fields the document did not state stay as they are. */

import type { ImportBookingResponse } from '../../../../shared/api.ts';
import { diffDays, formatDate, isValidDate } from '../../../../shared/engine/time.ts';
import type { PlannerDraft } from '../model.ts';

function stated<T extends object>(values: T | undefined): Partial<T> {
  return Object.fromEntries(
    Object.entries(values ?? {}).filter(([, value]) => value !== undefined && value !== ''),
  ) as Partial<T>;
}

export interface BookingFill {
  patch: Partial<PlannerDraft>;
  /** Plain names of what the patch changes. */
  filled: string[];
  /** Said when the booking disagrees with dates the traveler chose. */
  keptDates?: string;
}

export function bookingFill(draft: PlannerDraft, found: ImportBookingResponse): BookingFill {
  const patch: Partial<PlannerDraft> = {};
  const filled: string[] = [];

  for (const [key, label] of [
    ['arrival', 'Arrival'],
    ['departure', 'Departure'],
  ] as const) {
    const values = stated(found.logistics[key]);
    // A transfer type alone says nothing about the trip.
    if (!values.time && !values.location && !values.reference) continue;
    patch[key] = {
      ...draft[key],
      // The old position and address belong to the old station.
      ...(values.location ? { coordinates: undefined, address: undefined } : {}),
      ...values,
    };
    filled.push(label);
  }

  const stay = stated(found.logistics.accommodation);
  if (stay.name || stay.address) {
    patch.stay = {
      booked: true,
      name: stay.name ?? draft.stay.name,
      address: stay.address ?? (stay.name ? '' : draft.stay.address),
      ...(stay.coordinates ? { coordinates: stay.coordinates } : {}),
      ...(stay.place ? { place: stay.place } : {}),
    };
    filled.push('Where you are staying');
  }

  // Dates, destination and head count only fill gaps: what the traveler chose stands. A rough
  // month is not a choice of days, so a booked date replaces it.
  let keptDates: string | undefined;
  const { startDate, endDate } = found;
  if (startDate && isValidDate(startDate)) {
    if (draft.dateMode === 'month' || !draft.startDate) {
      patch.dateMode = 'exact';
      patch.startDate = startDate;
      const days = endDate && isValidDate(endDate) ? diffDays(startDate, endDate) + 1 : 0;
      if (days >= 1 && days <= 30) patch.days = days;
      filled.push('Dates');
    } else if (draft.startDate !== startDate) {
      keptDates = `The booking is for ${formatDate(startDate)}. Your start date stays as you set it.`;
    }
  }
  if (!draft.destination.name.trim() && found.destination?.trim()) {
    patch.destination = { name: found.destination.trim().slice(0, 200) };
    filled.push('Destination');
  }
  if (draft.travelers === undefined && !draft.overrides.companions && found.travelers) {
    patch.travelers = Math.min(50, Math.max(1, Math.round(found.travelers)));
    filled.push('Travelers');
  }
  return { patch, filled, ...(keptDates ? { keptDates } : {}) };
}
