/** What a trip holds that its owner may not want to pass on, counted for the share choices. */

import type { Itinerary } from '../../../../shared/schemas.ts';
import { countLabel } from '../../../lib/trip/labels.ts';

export interface PrivateContents {
  /** Stops with a note of the traveler's own, or a personal "why this was picked". */
  stopNotes: number;
  tripNotes: boolean;
  /** Stops with an amount actually paid. */
  paid: number;
  budget: boolean;
  /** Booking, flight or train references. */
  references: number;
  /** A name or address for where the party stays. */
  stay: boolean;
}

export function privateContents(trip: Itinerary): PrivateContents {
  const stops = trip.days.flatMap((day) => day.activities);
  const { arrival, departure, accommodation } = trip.logistics;
  return {
    stopNotes: stops.filter((a) => a.userNotes?.trim() || a.why?.trim()).length,
    tripNotes: Boolean(trip.notes?.trim()),
    paid: stops.filter((a) => a.actualCost !== undefined).length,
    budget: trip.totalBudget > 0,
    references: [arrival, departure].filter((t) => t.reference?.trim()).length,
    stay: Boolean(accommodation.name.trim() || accommodation.address.trim()),
  };
}

export function bookingSummary({ stay, references }: PrivateContents): string {
  const parts = [
    stay ? 'where you stay' : '',
    references > 0 ? countLabel(references, 'booking reference') : '',
  ].filter(Boolean);
  return parts.length > 0
    ? `This trip has ${parts.join(' and ')}.`
    : 'This trip has no bookings or place to stay.';
}

export function notesSummary({ stopNotes, tripNotes }: PrivateContents): string {
  const parts = [
    stopNotes > 0 ? `${countLabel(stopNotes, 'stop')} with notes or reasons` : '',
    tripNotes ? 'your trip brief' : '',
  ].filter(Boolean);
  return parts.length > 0 ? `This trip has ${parts.join(' and ')}.` : 'This trip has no notes.';
}

export function paidSummary({ paid, budget }: PrivateContents): string {
  const parts = [paid > 0 ? `payments for ${countLabel(paid, 'stop')}` : '', budget ? 'a budget' : ''].filter(
    Boolean,
  );
  const has = parts.length > 0 ? `This trip has ${parts.join(' and ')}.` : 'No payments or budget yet.';
  return `${has} Estimates are always included.`;
}

/** What the plan as text tells about its owner, all of which a link leaves out unless asked. */
export function privateInText(trip: Itinerary): string[] {
  const { references, stay, paid, budget } = privateContents(trip);
  const notes = trip.days.some((day) => day.activities.some((a) => a.userNotes?.trim()));
  return [
    references > 0 ? 'booking references' : '',
    stay ? 'where you stay' : '',
    notes ? 'your notes' : '',
    paid > 0 ? 'what you paid' : '',
    budget ? 'your budget' : '',
  ].filter(Boolean);
}

/** For the recipient: which private things the sender chose to include. */
export function includedPrivately(shared: Itinerary): string[] {
  const found = privateContents(shared);
  return [
    found.references > 0 || shared.logistics.accommodation.name ? 'booking details' : '',
    found.stopNotes > 0 || found.tripNotes ? 'notes' : '',
    found.paid > 0 ? 'what was paid' : '',
    found.budget ? 'the budget' : '',
  ].filter(Boolean);
}
