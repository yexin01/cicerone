/** What a request means once preferences, pace, logistics and imports are read together. */
import { parseLegacyBudget } from '../../../shared/currency.ts';
import {
  dayWindow,
  formatTime,
  hasFreeTime,
  isValidDate,
  MINUTES_PER_DAY,
  nowTimeInTimeZone,
  parseTime,
  roundUpMinutes,
  todayInTimeZone,
  travelDayWindow,
  type DayWindow,
} from '../../../shared/engine/index.ts';
import { mergePreferences, paceSettings, type PaceSettings } from '../../../shared/personalization.ts';
import type { TravelerProfile } from '../../../shared/profile.ts';
import type {
  ActivityType,
  LatLng,
  PlaceProviderId,
  TravelMode,
  TravelPreferences,
  TripInput,
} from '../../../shared/schemas.ts';
import { AppError } from '../../lib/errors.ts';
import { CAPS } from './limits.ts';
import { cleanName, cleanProse, nameKey } from './text.ts';

export { dayWindow, travelDayWindow, type DayWindow } from '../../../shared/engine/index.ts';

export interface WishedPlace {
  name: string;
  note?: string;
  city?: string;
  category?: ActivityType;
}

export const NO_FREE_TIME = 'no free time';

/** The window as a prompt says it: "09:00-22:00". */
export const freeTimeIn = (window: DayWindow): string =>
  hasFreeTime(window)
    ? `${formatTime(window.start)}-${formatTime(window.end % MINUTES_PER_DAY)}`
    : NO_FREE_TIME;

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

/** An imported place that says which one it is. */
export interface PinnedPlace {
  /** What the provider in use knows it by. */
  id?: string;
  /** Where to look for it. */
  near?: LatLng;
  /** Where it is even if nothing is found there. A position from Google is not ours to keep. */
  pin?: LatLng;
}

/** Imports that were matched to a place, by the traveler or for them to check, or came with a pin; by name. */
export function pinnedPlaces(
  wishlist: TripInput['wishlist'],
  provider: PlaceProviderId,
): ReadonlyMap<string, PinnedPlace[]> {
  const pinned = new Map<string, PinnedPlace[]>();
  const places = (wishlist ?? []).flatMap((item) => item.places ?? []).slice(0, CAPS.importsRead);
  for (const { name, place, location } of places) {
    const id = place?.provider === provider ? place.id : undefined;
    const near = place?.location ?? location;
    const pin = location ?? (place?.provider === 'google' ? undefined : near);
    const key = nameKey(cleanName(name));
    if (key && (id || near)) pinned.set(key, [...(pinned.get(key) ?? []), { id, near, pin }]);
  }
  return pinned;
}

/** The request schemas only check the shape of a date: "2027-02-30" gets this far. */
export function requireRealDates(dates: Iterable<string>): void {
  for (const date of dates) {
    if (!isValidDate(date)) {
      throw new AppError('bad_request', 'One of the dates does not exist. Please check the trip’s dates.');
    }
  }
}

/** A date and time at the destination. */
export interface Moment {
  date: string;
  time: string;
}

/** To read the plan and get to its first stop. */
const HEAD_START_MINUTES = 30;

/** For a trip that has begun: from when on there is something left to plan. */
export function planningStart(
  timeZone: string | undefined,
  dates: readonly string[],
  instant: Date,
): Moment | undefined {
  if (!timeZone || !dates.includes(todayInTimeZone(timeZone, instant))) return undefined;
  const start = new Date(instant.getTime() + HEAD_START_MINUTES * 60_000);
  return { date: todayInTimeZone(timeZone, start), time: nowTimeInTimeZone(timeZone, start) };
}

/** When there is something to plan on a day of the trip: not before arrival, after departure or in the past. */
export function planningWindow(
  { window, input, from }: Pick<TripRequest, 'window' | 'input' | 'from'>,
  { dayNumber, date }: { dayNumber: number; date: string },
  dayNumbers: readonly number[],
): DayWindow {
  const left = travelDayWindow(window, input.logistics, dayNumber, dayNumbers);
  if (!from || date > from.date) return left;
  const now = date < from.date ? left.end : roundUpMinutes(parseTime(from.time), 15);
  return { ...left, start: Math.max(left.start, now) };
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
  /** Of a trip that has begun: nothing is planned before then. */
  from?: Moment;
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
