/** Holidays and events laid against the days of the trip. */

import type { NewActivity } from '../../../shared/ops.ts';
import { isSafeHttpUrl } from '../../../shared/links.ts';
import type { ActivityType, DestinationBrief, Itinerary, TripEvent } from '../../../shared/schemas.ts';

export interface HolidayImpact {
  date: string;
  name: string;
  localName?: string;
  /** The planned day it falls on. */
  dayNumber: number | undefined;
  /** Visits planned that day, which may find doors closed or queues longer. */
  stops: string[];
}

type Holiday = NonNullable<DestinationBrief['holidays']>[number];

/** Holidays between the first and last day of the trip, in date order. */
export function holidayImpacts(trip: Itinerary, holidays: readonly Holiday[] | undefined): HolidayImpact[] {
  const dates = trip.days.map((d) => d.date).sort();
  const first = dates[0];
  const last = dates.at(-1);
  if (!first || !last) return [];
  return (holidays ?? [])
    .filter((h) => h.date >= first && h.date <= last)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((holiday) => {
      const day = trip.days.find((d) => d.date === holiday.date);
      const stops = (day?.activities ?? [])
        .filter((a) => a.type !== 'logistics' && a.type !== 'transport' && a.type !== 'blocked')
        .map((a) => a.title);
      return {
        date: holiday.date,
        name: holiday.name,
        ...(holiday.localName && holiday.localName !== holiday.name ? { localName: holiday.localName } : {}),
        dayNumber: day?.dayNumber,
        stops,
      };
    });
}

/** The days an event can be added to: those it is on, or any day when its date is not known. */
export function eventDays(trip: Itinerary, event: TripEvent): { dayNumber: number; date: string }[] {
  const from = event.date;
  const to = event.endDate && from && event.endDate > from ? event.endDate : from;
  return trip.days
    .filter((day) => from === undefined || (day.date >= from && day.date <= (to ?? from)))
    .map(({ dayNumber, date }) => ({ dayNumber, date }));
}

const normal = (text: string) => text.trim().toLocaleLowerCase().slice(0, 200);

/** The day the event already is on the plan, if it is. */
export function plannedOn(trip: Itinerary, event: TripEvent): number | undefined {
  const name = normal(event.name);
  return trip.days.find((d) => d.activities.some((a) => normal(a.title) === name))?.dayNumber;
}

function eventType(category: string | undefined): ActivityType {
  const text = category?.toLocaleLowerCase() ?? '';
  if (/music|concert|night/.test(text)) return 'nightlife';
  if (/food|drink|wine|market/.test(text)) return 'food';
  if (/art|culture|theat|museum|festival|exhib|film/.test(text)) return 'culture';
  return 'leisure';
}

export function eventActivity(event: TripEvent): NewActivity {
  return {
    title: event.name.slice(0, 200),
    type: eventType(event.category),
    durationMinutes: 120,
    ...(event.venue ? { location: event.venue.slice(0, 300) } : {}),
    ...(event.description ? { description: event.description.slice(0, 2000) } : {}),
    ...(event.url && isSafeHttpUrl(event.url)
      ? { links: [{ kind: 'info' as const, label: 'Event page', url: event.url }] }
      : {}),
    tips: ['Check the start time and tickets with the organiser before you go.'],
    tags: ['event'],
  };
}
