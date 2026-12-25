/**
 * What the planner form holds, what that means next to the traveler's profile, and the request it
 * becomes. The draft stores only this trip's own values: everything taken from the profile is
 * applied when read, so it follows the profile until the traveler changes it for this trip.
 */

import { z } from 'zod';
import { SMALL_HOURS_END } from '../../../shared/engine/schedule.ts';
import { addDays, isValidDate, parseTime } from '../../../shared/engine/time.ts';
import { paceSettings } from '../../../shared/personalization.ts';
import type { TravelerProfile } from '../../../shared/profile.ts';
import {
  BudgetStyleSchema,
  CompanionsSchema,
  LatLngSchema,
  MobilitySchema,
  PaceSchema,
  PlaceRefSchema,
  TimeSchema,
  TransferTypeSchema,
  TravelModeSchema,
  type TravelPreferences,
  type TripInputSchema,
  type WishlistItem,
} from '../../../shared/schemas.ts';
import { parseAmount } from './amount.ts';
import { flexibleStart, formatMonth } from './dates.ts';

const Place = z.object({
  name: z.string(),
  placeId: z.string().optional().catch(undefined),
  location: LatLngSchema.optional().catch(undefined),
  countryCode: z.string().length(2).optional().catch(undefined),
  ref: PlaceRefSchema.optional().catch(undefined),
});
export type DraftPlace = z.infer<typeof Place>;

const Transfer = z.object({
  type: TransferTypeSchema.catch('flight'),
  location: z.string().catch(''),
  time: z.string().catch(''),
  address: z.string().optional().catch(undefined),
  reference: z.string().optional().catch(undefined),
  coordinates: LatLngSchema.optional().catch(undefined),
});
export type DraftTransfer = z.infer<typeof Transfer>;

const Stay = z.object({
  /** `false` = "not booked yet": whatever is typed is kept but not sent. */
  booked: z.boolean().catch(true),
  name: z.string().catch(''),
  address: z.string().catch(''),
  coordinates: LatLngSchema.optional().catch(undefined),
  place: PlaceRefSchema.optional().catch(undefined),
});
export type DraftStay = z.infer<typeof Stay>;

const texts = z.array(z.string()).optional().catch(undefined);

/** This trip's differences from the profile. `''` means "no preference for this trip". */
const Overrides = z.object({
  interests: texts,
  pace: PaceSchema.optional().catch(undefined),
  budgetStyle: z
    .union([BudgetStyleSchema, z.literal('')])
    .optional()
    .catch(undefined),
  companions: z
    .union([CompanionsSchema, z.literal('')])
    .optional()
    .catch(undefined),
  /** As typed: "4, 9". */
  kidsAges: z.string().optional().catch(undefined),
  mobility: MobilitySchema.optional().catch(undefined),
  dietary: texts,
  avoid: texts,
  transportModes: z.array(TravelModeSchema).optional().catch(undefined),
  dayStart: TimeSchema.optional().catch(undefined),
  dayEnd: TimeSchema.optional().catch(undefined),
});
export type Overrides = z.infer<typeof Overrides>;

export const INTAKE_FIELDS = ['destination', 'startDate', 'durationDays', 'travelers'] as const;
export type IntakeField = (typeof INTAKE_FIELDS)[number];

/** How the form came to be filled in by someone other than the traveler typing into it. */
const Intake = z.object({
  source: z.enum(['describe', 'idea']),
  /** What is still worth asking, at most two. */
  open: z.array(z.object({ field: z.enum(INTAKE_FIELDS), question: z.string() })).catch([]),
  /** The draft this one replaced, so it can be brought back. */
  replaced: z.unknown().optional(),
});
export type Intake = z.infer<typeof Intake>;

const emptyTransfer = (): DraftTransfer => ({ type: 'flight', location: '', time: '' });
const emptyStay = (): DraftStay => ({ booked: true, name: '', address: '' });

export const DraftSchema = z.object({
  destination: Place.catch(() => ({ name: '' })),
  dateMode: z.enum(['exact', 'month']).catch('exact'),
  /** `''` until the traveler picks one: two weeks from the day it is read. */
  startDate: z.string().catch(''),
  month: z.string().catch(''),
  days: z.number().int().min(1).max(30).catch(3),
  travelers: z.number().int().min(1).max(50).optional().catch(undefined),
  /** As typed; empty = let Cicerone suggest one. */
  budget: z.string().catch(''),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional()
    .catch(undefined),
  overrides: Overrides.catch(() => ({})),
  arrival: Transfer.catch(emptyTransfer),
  departure: Transfer.catch(emptyTransfer),
  stay: Stay.catch(emptyStay),
  mustSee: z.string().catch(''),
  /** Keys of saved places to include, see `savedPlaces.ts`. */
  savedPlaces: z.array(z.string()).catch(() => []),
  notes: z.string().catch(''),
  intake: Intake.optional().catch(undefined),
  /** Counts edits, so a finished plan only clears the draft it was made from. */
  revision: z.number().int().catch(0),
  /** The revision last sent for planning, until that run has an outcome. */
  submitted: z.number().int().optional().catch(undefined),
});
export type PlannerDraft = z.infer<typeof DraftSchema>;

export const emptyDraft = (): PlannerDraft => DraftSchema.parse({});

/** Whether there is nothing in the draft that would be missed. */
export function isBlank(draft: PlannerDraft): boolean {
  return (
    !draft.destination.name.trim() &&
    !draft.startDate &&
    !draft.budget.trim() &&
    !draft.mustSee.trim() &&
    !draft.notes.trim() &&
    !draft.stay.name.trim() &&
    !draft.arrival.location &&
    !draft.arrival.time &&
    !draft.departure.location &&
    !draft.departure.time &&
    draft.savedPlaces.length === 0 &&
    Object.values(draft.overrides).every((value) => value === undefined)
  );
}

/* ------------------------------------------------------------------ */
/* The draft next to the profile                                       */
/* ------------------------------------------------------------------ */

export function parseAges(text: string): number[] | null {
  const parts = text.split(/[,;\s]+/).filter(Boolean);
  const ages = parts.map(Number);
  return ages.every((age, i) => /^\d{1,2}$/.test(parts[i]!) && age <= 17) ? ages : null;
}

export interface Effective {
  /** The first day to plan; `''` when a flexible month has passed. */
  startDate: string;
  travelers: number;
  currency: string;
  interests: string[];
  /** Profile preferences with this trip's changes applied. */
  preferences: TravelPreferences;
  dayStart: string;
  dayEnd: string;
}

export function effective(draft: PlannerDraft, profile: TravelerProfile, today: string): Effective {
  const { overrides } = draft;
  const preferences: Record<string, unknown> = { ...profile.preferences };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined || key === 'interests') continue;
    if (value === '') delete preferences[key];
    else preferences[key] = key === 'kidsAges' ? (parseAges(value as string) ?? []) : value;
  }
  if (preferences.companions !== undefined && preferences.companions !== 'family')
    delete preferences.kidsAges;
  const merged = preferences as TravelPreferences;
  const pace = paceSettings(merged.pace);
  const children = merged.kidsAges?.length ?? 0;
  // The head count nobody set yet: two adults, and the children whose ages were given.
  const party = merged.companions === 'solo' ? 1 : Math.min(50, 2 + children);

  return {
    startDate:
      draft.dateMode === 'month'
        ? (flexibleStart(draft.month, today) ?? '')
        : draft.startDate || addDays(today, 14),
    travelers: draft.travelers ?? party,
    currency:
      draft.currency ?? (/^[A-Z]{3}$/.test(profile.homeCurrency ?? '') ? profile.homeCurrency! : 'EUR'),
    interests: overrides.interests ?? profile.interests,
    preferences: merged,
    dayStart: merged.dayStart ?? pace.dayStart,
    dayEnd: merged.dayEnd ?? pace.dayEnd,
  };
}

export type ProfileField = keyof Overrides;
/** Where the value of a field comes from: the profile, a change for this trip, or neither. */
export type Origin = 'profile' | 'trip' | 'none';

function profileValue(profile: TravelerProfile, field: ProfileField): unknown {
  if (field === 'interests') return profile.interests;
  if (field === 'kidsAges') return profile.preferences.kidsAges?.join(', ');
  return profile.preferences[field];
}

const blank = (value: unknown): boolean =>
  value === undefined || value === '' || (Array.isArray(value) && value.length === 0);

export function originOf(draft: PlannerDraft, profile: TravelerProfile, field: ProfileField): Origin {
  // Nothing to point back to when the profile says nothing.
  if (blank(profileValue(profile, field))) return 'none';
  return draft.overrides[field] === undefined ? 'profile' : 'trip';
}

const sameValue = (a: unknown, b: unknown): boolean => {
  if (blank(a) || blank(b)) return blank(a) && blank(b);
  if (!Array.isArray(a) || !Array.isArray(b)) return a === b;
  return a.length === b.length && a.every((item) => b.includes(item));
};

/** Sets a value for this trip; a value equal to the profile's goes back to following the profile. */
export function withOverride<K extends ProfileField>(
  draft: PlannerDraft,
  profile: TravelerProfile,
  field: K,
  value: Overrides[K] | undefined,
): Overrides {
  const overrides = { ...draft.overrides };
  if (value === undefined || sameValue(value, profileValue(profile, field))) delete overrides[field];
  else overrides[field] = value;
  return overrides;
}

/* ------------------------------------------------------------------ */
/* Validation and the request                                          */
/* ------------------------------------------------------------------ */

export type FieldName = 'destination' | 'startDate' | 'month' | 'budget' | 'kidsAges' | 'dayEnd';
export type FormErrors = Partial<Record<FieldName, string>>;

export function validate(draft: PlannerDraft, value: Effective, today: string): FormErrors {
  const errors: FormErrors = {};
  if (!draft.destination.name.trim()) errors.destination = 'Say where you want to go.';
  if (draft.dateMode === 'month') {
    if (!value.startDate) errors.month = 'Pick a month that has not passed.';
  } else if (!isValidDate(value.startDate)) {
    errors.startDate = 'Pick the first day of the trip.';
  } else if (addDays(value.startDate, draft.days - 1) < addDays(today, -1)) {
    // A day of slack: the destination may still be on yesterday's date.
    errors.startDate = 'Those dates have passed. Pick a new start date.';
  } else if (value.startDate > addDays(today, 3 * 366)) {
    errors.startDate = 'Pick a date within the next three years.';
  }
  const budget = draft.budget.trim();
  if (budget && parseAmount(budget) === null) {
    errors.budget = /\p{Sc}|\p{L}/u.test(budget)
      ? 'Enter just the number, and pick the currency next to it.'
      : 'Enter an amount above zero, or leave it empty.';
  }
  const ages = draft.overrides.kidsAges;
  if (value.preferences.companions === 'family') {
    if (ages !== undefined && parseAges(ages) === null) {
      errors.kidsAges = 'Enter ages from 0 to 17, separated by commas.';
    } else if ((value.preferences.kidsAges?.length ?? 0) >= value.travelers) {
      errors.kidsAges = 'Travelers counts everyone, children included. Raise it or remove an age.';
    }
  }
  if (!endsAfterStart(value)) errors.dayEnd = 'The day should end after it starts.';
  return errors;
}

/** "01:00" is the night after a day that starts at 10:00; "08:00" is a slip of the pen. */
function endsAfterStart({ dayStart, dayEnd }: Pick<Effective, 'dayStart' | 'dayEnd'>): boolean {
  return dayEnd > dayStart || (dayEnd < dayStart && parseTime(dayEnd) < SMALL_HOURS_END);
}

function transfer({ type, location, time, address, reference, coordinates }: DraftTransfer) {
  return {
    type,
    location: location.trim().slice(0, 200),
    time,
    ...(address?.trim() ? { address: address.trim().slice(0, 300) } : {}),
    ...(reference?.trim() ? { reference: reference.trim().slice(0, 100) } : {}),
    ...(coordinates ? { coordinates } : {}),
  };
}

function accommodation(stay: DraftStay) {
  if (!stay.booked || !stay.name.trim()) {
    return { name: '', address: stay.booked ? stay.address.trim().slice(0, 300) : '' };
  }
  return {
    name: stay.name.trim().slice(0, 200),
    address: stay.address.trim().slice(0, 300),
    ...(stay.coordinates ? { coordinates: stay.coordinates } : {}),
    ...(stay.place ? { place: stay.place } : {}),
  };
}

const NOTES_LIMIT = 2000;

function notesFor(draft: PlannerDraft): string {
  const flexible =
    draft.dateMode === 'month' && draft.month
      ? `The dates are flexible: any time in ${formatMonth(draft.month, 'en')} works.`
      : '';
  const own = draft.notes.trim().slice(0, NOTES_LIMIT - (flexible ? flexible.length + 2 : 0));
  return [own, flexible].filter(Boolean).join('\n\n');
}

export function toTripInput(
  draft: PlannerDraft,
  value: Effective,
  wishlist: WishlistItem[] = [],
): z.input<typeof TripInputSchema> {
  const { destination } = draft;
  const name = destination.name.trim().slice(0, 200);
  const budget = draft.budget.trim() ? parseAmount(draft.budget) : null;
  const notes = notesFor(draft);
  const mustVisit = draft.mustSee.trim().slice(0, 2000);
  return {
    destination: name,
    ...(destination.placeId || destination.location
      ? {
          destinationPlace: {
            name,
            ...(destination.placeId ? { placeId: destination.placeId } : {}),
            ...(destination.location ? { location: destination.location } : {}),
            ...(destination.countryCode ? { countryCode: destination.countryCode } : {}),
          },
        }
      : {}),
    startDate: value.startDate,
    durationDays: draft.days,
    travelers: value.travelers,
    ...(budget === null ? {} : { budgetAmount: budget }),
    currency: value.currency,
    interests: value.interests.slice(0, 30),
    ...(mustVisit ? { mustVisit } : {}),
    logistics: {
      arrival: transfer(draft.arrival),
      departure: transfer(draft.departure),
      accommodation: accommodation(draft.stay),
    },
    preferences: value.preferences,
    ...(notes ? { notes } : {}),
    ...(wishlist.length > 0 ? { wishlist: wishlist.slice(0, 50) } : {}),
  };
}

/**
 * The profile to send with this request. Planning merges the profile with the trip, so a preference
 * dropped for this trip has to be dropped here too. The stored profile is not touched.
 */
export const profileForRequest = (profile: TravelerProfile, value: Effective): TravelerProfile => ({
  ...profile,
  interests: value.interests,
  preferences: value.preferences,
});
