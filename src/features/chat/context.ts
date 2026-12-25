/**
 * What the next message will be about, besides the trip itself: the stop or day in view, and the
 * traveler's position if they shared it. Each can be left out. Pure.
 */

import type { Itinerary, LatLng } from '../../../shared/schemas.ts';
import type { UserLocation } from '../../lib/stores/ui.ts';
import type { ContextChoice } from './request.ts';

/** A position older than this says nothing about where the traveler is now. */
const LOCATION_MAX_AGE_MS = 2 * 60 * 60 * 1000;

export interface Selection {
  dayNumber: number | null;
  activityId: string | null;
}

/** What "Ask Cicerone about this" pointed at. It holds until the traveler selects something else. */
export interface PinnedContext extends Selection {
  /** The selection at the time. */
  seen: string;
}

export interface Dismissed {
  /** The selection the chips were removed from. */
  key: string;
  stop: boolean;
  day: boolean;
  /** `at` of the position that was removed. */
  location: string | null;
}

export const NOTHING_DISMISSED: Dismissed = { key: '', stop: false, day: false, location: null };

export const selectionKey = ({ dayNumber, activityId }: Selection) =>
  `${dayNumber ?? ''}|${activityId ?? ''}`;

export interface ContextView {
  /** Identifies what the chips stand for, for dismissing them. */
  key: string;
  stop?: { id: string; title: string; dayNumber: number };
  dayNumber?: number;
  location?: { value: LatLng; at: string };
}

export function resolveContext(input: {
  trip: Itinerary | undefined;
  selection: Selection;
  pinned: PinnedContext | null;
  dismissed: Dismissed;
  userLocation: UserLocation | null;
  now: number;
}): ContextView {
  const { trip, selection, pinned, dismissed, userLocation, now } = input;
  const current = selectionKey(selection);
  const asked = pinned && pinned.seen === current ? pinned : null;
  const about = asked ?? selection;
  const key = selectionKey(about);
  const off = dismissed.key === key ? dismissed : NOTHING_DISMISSED;

  const found = trip?.days
    .flatMap((day) => day.activities.map((activity) => ({ activity, dayNumber: day.dayNumber })))
    .find(({ activity }) => activity.id === about.activityId);
  const dayNumber = found?.dayNumber ?? about.dayNumber;

  const fresh =
    userLocation &&
    userLocation.at !== dismissed.location &&
    now - Date.parse(userLocation.at) <= LOCATION_MAX_AGE_MS;

  return {
    key,
    ...(found && !off.stop
      ? { stop: { id: found.activity.id, title: found.activity.title, dayNumber: found.dayNumber } }
      : {}),
    ...(!off.day && dayNumber !== null && trip?.days.some((d) => d.dayNumber === dayNumber)
      ? { dayNumber }
      : {}),
    ...(fresh ? { location: { value: userLocation.location, at: userLocation.at } } : {}),
  };
}

export function requestContext(view: ContextView): ContextChoice {
  return {
    ...(view.dayNumber === undefined ? {} : { selectedDayNumber: view.dayNumber }),
    ...(view.stop ? { selectedActivityId: view.stop.id } : {}),
    ...(view.location ? { userLocation: view.location.value } : {}),
  };
}
