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
  MAX_TRIP_DAYS,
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
  /** The revision it was filled in at: anything later is the traveler's own work. */
  revision: z.number().int().optional().catch(undefined),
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
  days: z.number().int().min(1).max(MAX_TRIP_DAYS).catch(3),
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

/** What the traveler put into the draft, as text: without its history and without stray spaces. */
const contentOf = (draft: PlannerDraft): string =>
  JSON.stringify(
    DraftSchema.parse({ ...draft, intake: undefined, revision: 0, submitted: undefined }),
    (_, value: unknown) => (typeof value === 'string' ? value.trim() : value),
  );

/** Whether there is nothing in the draft that would be missed. */
export const isBlank = (draft: PlannerDraft): boolean => contentOf(draft) === contentOf(emptyDraft());

/* ------------------------------------------------------------------ */
/* The draft next to the profile                                       */
/* ------------------------------------------------------------------ */

export function parseAges(text: string): number[] | null {
  const parts = text.split(/[,;\s]+/).filter(Boolean);
  const ages = parts.map(Number);
  return ages.every((age, i) => /^\d{1,2}$/.test(parts[i]!) && age <= 17) ? ages : null;
}

/** What amounts are in until the traveler picks another currency for a trip. */
export const homeCurrencyOf = ({ homeCurrency }: TravelerProfile): string =>
  homeCurrency && /^[A-Z]{3}$/.test(homeCurrency) ? homeCurrency : 'EUR';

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

/** Whether that many travelers can be a couple, a family with these children and so on. */
function fits({ companions, kidsAges }: TravelPreferences, travelers: number): boolean {
  if (companions === 'solo') return travelers === 1;
  if (companions === 'couple') return travelers === 2;
  return !companions || travelers > Math.max(1, companions === 'family' ? (kidsAges?.length ?? 0) : 1);
}

/** The profile's preferences with this trip's changes applied. */
function preferencesFor({ overrides, travelers }: PlannerDraft, profile: TravelerProfile): TravelPreferences {
  const applied: Record<string, unknown> = { ...profile.preferences };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined || key === 'interests') continue;
    if (value === '') delete applied[key];
    else applied[key] = key === 'kidsAges' ? (parseAges(value as string) ?? []) : value;
  }
  const preferences = applied as TravelPreferences;
  if (overrides.companions === undefined) {
    // Children on the profile come along unless the trip says who is going.
    if (preferences.kidsAges?.length) preferences.companions ??= 'family';
    // How someone usually travels does not hold for a trip with another number of people. Children
    // typed for this trip are kept: the form says that they do not add up.
    const typed = preferences.companions === 'family' && overrides.kidsAges !== undefined;
    if (!typed && travelers !== undefined && !fits(preferences, travelers)) delete preferences.companions;
  }
  if (preferences.companions !== 'family') delete preferences.kidsAges;
  return preferences;
}

export function effective(draft: PlannerDraft, profile: TravelerProfile, today: string): Effective {
  const preferences = preferencesFor(draft, profile);
  const pace = paceSettings(preferences.pace);
  const children = preferences.kidsAges?.length ?? 0;
  // The head count nobody set yet: two adults, and the children whose ages were given.
  const party = preferences.companions === 'solo' ? 1 : Math.min(50, 2 + children);

  return {
    startDate:
      draft.dateMode === 'month'
        ? (flexibleStart(draft.month, today, draft.days) ?? '')
        : draft.startDate || addDays(today, 14),
    travelers: draft.travelers ?? party,
    currency: draft.currency ?? homeCurrencyOf(profile),
    interests: draft.overrides.interests ?? profile.interests,
    preferences,
    dayStart: preferences.dayStart ?? pace.dayStart,
    dayEnd: preferences.dayEnd ?? pace.dayEnd,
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

/** Sets the head count. "Just me" or "a couple" chosen earlier gives way when it cannot hold any more. */
export function chooseTravelers(draft: PlannerDraft, travelers: number): Partial<PlannerDraft> {
  const { companions, ...others } = draft.overrides;
  // children typed for this trip are not dropped: the form says that they do not add up
  const holds = !companions || companions === 'family' || fits({ companions }, travelers);
  return { travelers, ...(holds ? {} : { overrides: others }) };
}

/** Sets who is going. A head count given earlier that cannot be theirs goes back to the usual one. */
export function chooseCompanions(
  draft: PlannerDraft,
  profile: TravelerProfile,
  companions: Overrides['companions'],
): Partial<PlannerDraft> {
  const overrides = withOverride(draft, profile, 'companions', companions);
  const chosen = preferencesFor({ ...draft, overrides, travelers: undefined }, profile);
  const holds = draft.travelers === undefined || fits(chosen, draft.travelers);
  return { overrides, ...(holds ? {} : { travelers: undefined }) };
}

/* ------------------------------------------------------------------ */
/* Validation and the request                                          */
/* ------------------------------------------------------------------ */

export type FieldName =
  | 'destination'
  | 'startDate'
  | 'month'
  | 'budget'
  | 'kidsAges'
  | 'dayEnd'
  | 'departure'
  | 'mustSee'
  | 'notes';
export type FormErrors = Partial<Record<FieldName, string>>;

/** What a request has room for. The notes leave some of it for the sentence about flexible dates. */
export const TEXT_LIMITS = { destination: 200, mustSee: 2000, notes: 1900 } as const;

/** Said instead of cutting off the end without a word. */
export function tooLong(text: string, limit: number): string | undefined {
  const { length } = text.trim();
  return length > limit
    ? `Shorten this to ${limit.toLocaleString()} characters. It has ${length.toLocaleString()}.`
    : undefined;
}

/** What is said at once, without waiting for the plan to be asked for: a paste hides its own end. */
export function overLimit(draft: PlannerDraft): FormErrors {
  const errors: FormErrors = {};
  for (const [field, text] of [
    ['destination', draft.destination.name],
    ['mustSee', draft.mustSee],
    ['notes', draft.notes],
  ] as const) {
    const error = tooLong(text, TEXT_LIMITS[field]);
    if (error) errors[field] = error;
  }
  return errors;
}

export function validate(draft: PlannerDraft, value: Effective, today: string): FormErrors {
  const errors = overLimit(draft);
  if (!draft.destination.name.trim()) errors.destination = 'Say where you want to go.';
  // a link that is still being read, or that could not be
  else if (/https?:\/\//i.test(draft.destination.name)) {
    errors.destination = 'Type the name of the place instead of a link.';
  }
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
      : 'Enter an amount such as 1200, or leave it empty.';
  }
  const ages = draft.overrides.kidsAges;
  if (value.preferences.companions === 'family') {
    if (ages !== undefined && parseAges(ages) === null) {
      errors.kidsAges = 'Enter ages from 0 to 17, separated by commas.';
    } else if ((value.preferences.kidsAges?.length ?? 0) >= value.travelers) {
      errors.kidsAges =
        'Travelers counts everyone, children included. Raise it, remove an age or change who is going.';
    }
  }
  if (!endsAfterStart(value)) errors.dayEnd = 'The day should end after it starts.';
  const { arrival, departure } = draft;
  if (draft.days === 1 && arrival.time && departure.time && departure.time <= arrival.time) {
    errors.departure = 'You leave before you arrive. Change a time, or add a day.';
  }
  return errors;
}

/** "01:00" is the night after a day that starts at 10:00; "08:00" is a slip of the pen. */
function endsAfterStart({ dayStart, dayEnd }: Pick<Effective, 'dayStart' | 'dayEnd'>): boolean {
  return dayEnd > dayStart || (dayEnd < dayStart && parseTime(dayEnd) < SMALL_HOURS_END);
}

/** Shortened without leaving half of a character behind, which is not text any more. */
const cut = (text: string, max: number): string =>
  text
    .trim()
    .slice(0, max)
    .replace(/[\uD800-\uDBFF]$/, '');

/** As it is saved with a trip. */
export function transfer({ type, location, time, address, reference, coordinates }: DraftTransfer) {
  return {
    type,
    location: cut(location, 200),
    time,
    ...(address?.trim() ? { address: cut(address, 300) } : {}),
    ...(reference?.trim() ? { reference: cut(reference, 100) } : {}),
    ...(coordinates ? { coordinates } : {}),
  };
}

/** As it is saved with a trip. */
export function accommodation(stay: DraftStay) {
  if (!stay.booked || !stay.name.trim()) {
    return { name: '', address: stay.booked ? cut(stay.address, 300) : '' };
  }
  return {
    name: cut(stay.name, 200),
    address: cut(stay.address, 300),
    ...(stay.coordinates ? { coordinates: stay.coordinates } : {}),
    ...(stay.place ? { place: stay.place } : {}),
  };
}

/** One plan takes this many must-sees, the first ones of the list. */
export const MAX_MUST_SEES = 15;

/** The must-sees one by one, told apart the way the planner does. */
export function mustSees(text: string): string[] {
  const names = text
    .split(/[\n;,•|]+/)
    .map((entry) => entry.replace(/^\s*(?:\d{1,2}[.)]|[-*])\s+/, '').trim())
    .filter((entry) => /[\p{L}\p{N}]/u.test(entry));
  return [...new Map(names.map((name) => [name.toLowerCase(), name])).values()];
}

function notesFor(draft: PlannerDraft): string {
  const flexible =
    draft.dateMode === 'month' && draft.month
      ? `The dates are flexible: any time in ${formatMonth(draft.month, 'en')} works.`
      : '';
  return [cut(draft.notes, TEXT_LIMITS.notes), flexible].filter(Boolean).join('\n\n');
}

export function toTripInput(
  draft: PlannerDraft,
  value: Effective,
  wishlist: WishlistItem[] = [],
): z.input<typeof TripInputSchema> {
  const { destination } = draft;
  const name = cut(destination.name, TEXT_LIMITS.destination);
  const budget = draft.budget.trim() ? parseAmount(draft.budget) : null;
  const notes = notesFor(draft);
  const mustVisit = cut(draft.mustSee, TEXT_LIMITS.mustSee);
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
