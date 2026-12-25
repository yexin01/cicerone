/** The planner form and the `TripInput` it becomes. */

import type { z } from 'zod';
import { addDays, isValidDate, todayInTimeZone } from '../../../shared/engine/time.ts';
import type { TravelerProfile } from '../../../shared/profile.ts';
import type { TravelPreferences, TripInputSchema } from '../../../shared/schemas.ts';
import type { PlaceSelection } from '../places/index.ts';

export type Pace = NonNullable<TravelPreferences['pace']>;

export interface PlannerForm {
  destination: PlaceSelection;
  startDate: string;
  days: number;
  travelers: number;
  /** As typed; empty = let the planner propose one. */
  budget: string;
  currency: string;
  interests: string[];
  pace: Pace;
  notes: string;
}

export type FormErrors = Partial<Record<'destination' | 'startDate' | 'budget', string>>;

export function initialForm(profile: TravelerProfile, now = new Date()): PlannerForm {
  return {
    destination: { name: '' },
    startDate: addDays(todayInTimeZone(undefined, now), 14),
    days: 3,
    travelers: 2,
    budget: '',
    currency: profile.homeCurrency || 'EUR',
    interests: [...profile.interests],
    pace: profile.preferences.pace ?? 'balanced',
    notes: '',
  };
}

export function validate(form: PlannerForm): FormErrors {
  const errors: FormErrors = {};
  if (!form.destination.name.trim()) errors.destination = 'Say where you want to go.';
  if (!isValidDate(form.startDate)) errors.startDate = 'Pick the first day of the trip.';
  const budget = Number(form.budget.replace(',', '.'));
  if (form.budget.trim() && !(Number.isFinite(budget) && budget >= 0)) {
    errors.budget = 'Enter an amount in digits, or leave it empty.';
  }
  return errors;
}

export function toTripInput(form: PlannerForm, profile: TravelerProfile): z.input<typeof TripInputSchema> {
  const { destination } = form;
  const budget = form.budget.trim() ? Number(form.budget.replace(',', '.')) : undefined;
  const transfer = { type: 'flight' as const, location: '', time: '' };
  return {
    destination: destination.name.trim().slice(0, 200),
    ...(destination.placeId || destination.location
      ? {
          destinationPlace: {
            name: destination.name,
            ...(destination.placeId ? { placeId: destination.placeId } : {}),
            ...(destination.location ? { location: destination.location } : {}),
            ...(destination.countryCode ? { countryCode: destination.countryCode } : {}),
          },
        }
      : {}),
    startDate: form.startDate,
    durationDays: form.days,
    travelers: form.travelers,
    ...(budget === undefined ? {} : { budgetAmount: budget }),
    currency: form.currency,
    interests: form.interests,
    logistics: { arrival: transfer, departure: transfer, accommodation: { name: '', address: '' } },
    preferences: { ...profile.preferences, pace: form.pace },
    ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
  };
}
