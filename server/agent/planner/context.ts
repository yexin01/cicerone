/** What a request means once preferences, pace, logistics and imports are read together. */
import { parseLegacyBudget } from '../../../shared/currency.ts';
import {
  ARRIVAL_BUFFER_MINUTES,
  dayEndMinutes,
  departureLimit,
  formatTime,
  isValidDate,
  MINUTES_PER_DAY,
  normalizeTime,
  parseTime,
  SMALL_HOURS_END,
  tryParseTime,
} from '../../../shared/engine/index.ts';
import { mergePreferences, paceSettings, type PaceSettings } from '../../../shared/personalization.ts';
import type { TravelerProfile } from '../../../shared/profile.ts';
import type {
  ActivityType,
  TravelMode,
  TravelPreferences,
  TripInput,
  TripLogistics,
} from '../../../shared/schemas.ts';
import { AppError } from '../../lib/errors.ts';
import { CAPS } from './limits.ts';
import { cleanName, cleanProse, nameKey } from './text.ts';

/** Minutes of the day, past 1440 after midnight. `start >= end`: there is no time to do anything. */
export interface DayWindow {
  start: number;
  end: number;
  /** Nothing at all may run past this (a departure). A night out may otherwise outlast `end`. */
  cutoff?: number;
}

export interface WishedPlace {
  name: string;
  note?: string;
  city?: string;
  category?: ActivityType;
}

export function dayWindow(preferences: TravelPreferences): DayWindow {
  const pace = paceSettings(preferences.pace);
  let start = tryParseTime(preferences.dayStart) ?? parseTime(pace.dayStart);
  let end = dayEndMinutes(preferences.dayEnd ?? pace.dayEnd, start) ?? MINUTES_PER_DAY;
  // the small hours are a late end; anything later "before the start" was not meant as one
  if (end >= MINUTES_PER_DAY + SMALL_HOURS_END) end = MINUTES_PER_DAY;
  if (preferences.avoid?.includes('early_mornings')) start = Math.max(start, 10 * 60);
  if (preferences.avoid?.includes('late_nights')) end = Math.min(end, 21 * 60 + 30);
  return { start, end };
}

/** The part of a day that is left once arrival and departure are taken out. */
export function travelDayWindow(
  base: DayWindow,
  logistics: TripLogistics,
  dayNumber: number,
  dayNumbers: readonly number[],
): DayWindow {
  let { start, end } = base;
  const arrival = dayNumber === Math.min(...dayNumbers) ? normalizeTime(logistics.arrival.time) : null;
  if (arrival) start = Math.max(start, parseTime(arrival) + ARRIVAL_BUFFER_MINUTES[logistics.arrival.type]);
  const home = departureLimit(logistics, dayNumber, dayNumbers);
  if (!home) return { ...base, start, end };
  const cutoff = Math.max(0, home.over);
  end = Math.min(end, cutoff);
  return { start, end, cutoff };
}

export const NO_FREE_TIME = 'no free time';

/** The window as a prompt says it: "09:00-22:00". */
export const freeTimeIn = ({ start, end }: DayWindow): string =>
  end - start >= 60 ? `${formatTime(start)}-${formatTime(end % MINUTES_PER_DAY)}` : NO_FREE_TIME;

/** The window as preferences, so the validator judges a day by the same hours the scheduler used. */
export function windowPreferences(window: DayWindow): Pick<TravelPreferences, 'dayStart' | 'dayEnd'> {
  return { dayStart: formatTime(window.start), dayEnd: formatTime(window.end % MINUTES_PER_DAY) };
}

export function travelModes(preferences: TravelPreferences): TravelMode[] {
  const chosen = preferences.transportModes?.length
    ? preferences.transportModes
    : (['walk', 'transit', 'drive'] as const);
  const modes = [...new Set<TravelMode>(['walk', ...chosen])];
  const reduced = preferences.mobility && preferences.mobility !== 'none';
  return reduced ? modes.filter((m) => m !== 'bicycle') : modes;
}

/**
 * What to offer first when a walk is too long. A traveler who named no modes has probably not got a
 * car, unless they arrive in one.
 */
export function legPreferences(preferences: TravelPreferences, arrivalType?: string): TravelPreferences {
  if (preferences.transportModes?.length) return preferences;
  return { ...preferences, transportModes: [arrivalType === 'car' ? 'drive' : 'transit'] };
}

export function languageCode(preferences: TravelPreferences): string | undefined {
  const tag = preferences.language?.trim();
  return tag && /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(tag) ? tag : undefined;
}

/** Splits the free-text must-see list into names. */
export function mustVisitNames(text: string | undefined): string[] {
  const names = (text ?? '')
    .split(/[\n;,•|]+/)
    .map((entry) => cleanName(entry.replace(/^\s*(?:\d{1,2}[.)]|[-*])\s+/, '')))
    .filter(Boolean);
  return [...new Map(names.map((n) => [nameKey(n), n])).values()];
}

/** Places found in the traveler's imports. All of it is untrusted text from outside. */
export function wishedPlaces(wishlist: TripInput['wishlist']): WishedPlace[] {
  const found = (wishlist ?? []).flatMap((item) =>
    item.places?.length ? item.places : item.analysis ? [{ name: item.analysis.possibleName }] : [],
  );
  // a request may list any number of places
  const places = found.slice(0, CAPS.importsRead).map((place): WishedPlace => ({
    name: cleanName(place.name),
    note: cleanProse('note' in place ? place.note : undefined, 200) || undefined,
    city: cleanName('city' in place ? place.city : undefined, 60) || undefined,
    category: 'category' in place ? place.category : undefined,
  }));
  const named = places.filter((p) => p.name);
  return [...new Map(named.map((p) => [nameKey(p.name), p])).values()];
}

/** The request schemas only check the shape of a date: "2027-02-30" gets this far. */
export function requireRealDates(dates: Iterable<string>): void {
  for (const date of dates) {
    if (!isValidDate(date)) {
      throw new AppError('bad_request', 'One of the dates does not exist. Please check the trip’s dates.');
    }
  }
}

export interface TripRequest {
  input: TripInput;
  profile?: TravelerProfile;
  destination: string;
  /** Of a destination picked on the map: tells it from its namesakes. */
  country?: string;
  travelers: number;
  preferences: TravelPreferences;
  pace: PaceSettings;
  window: DayWindow;
  mustVisit: string[];
  wishlist: WishedPlace[];
  /** Names of both kinds that this trip has no room for, so that they are not passed over in silence. */
  overlooked: { mustVisit: string[]; wishlist: string[] };
  /** The traveler's own budget for the whole party, when they gave one. */
  budget?: number;
  currency?: string;
}

const currencyCode = (value: string | undefined) => {
  const code = value?.trim().toUpperCase();
  return code && /^[A-Z]{3}$/.test(code) ? code : undefined;
};

const splitAt = <T>(list: T[], most: number): [T[], T[]] => [list.slice(0, most), list.slice(most)];

export function readRequest(input: TripInput, profile: TravelerProfile | undefined): TripRequest {
  const preferences = mergePreferences(profile?.preferences, input.preferences);
  const legacy = input.budgetAmount === undefined ? parseLegacyBudget(input.budget) : {};
  const budget = input.budgetAmount ?? legacy.amount;
  const pace = paceSettings(preferences.pace);
  const room = Math.min(CAPS.placesOfLongTrip, input.durationDays * pace.maxActivitiesPerDay);
  const [mustVisit, moreToSee] = splitAt(mustVisitNames(input.mustVisit), Math.max(CAPS.mustVisit, room));
  const [wishlist, moreWishes] = splitAt(wishedPlaces(input.wishlist), Math.max(CAPS.wishlistPlaces, room));
  return {
    input,
    profile,
    destination: cleanName(input.destination, 200) || 'your destination',
    travelers: input.travelers,
    preferences,
    pace,
    window: dayWindow(preferences),
    mustVisit,
    wishlist,
    overlooked: { mustVisit: moreToSee, wishlist: moreWishes.map((place) => place.name) },
    budget: budget !== undefined && budget > 0 ? budget : undefined,
    currency:
      currencyCode(input.currency) ??
      currencyCode(legacy.currency) ??
      (budget !== undefined ? currencyCode(profile?.homeCurrency) : undefined),
  };
}
