/**
 * The open trip as the model sees it: one compact line per stop, with the ids it needs to name
 * stops in tool calls. Only our own text is rendered (never provider names, addresses or hours).
 */
import {
  computeBudget,
  findFreeSlots,
  mergeWarnings,
  validateItinerary,
} from '../../../shared/engine/index.ts';
import { addMinutesToTime, formatDate, isValidDate, tryParseTime } from '../../../shared/engine/time.ts';
import { centroid } from '../../../shared/engine/geo.ts';
import { formatMoney } from '../../../shared/format.ts';
import type {
  Activity,
  ActivityWarning,
  DayPlan,
  Itinerary,
  LatLng,
  TravelPreferences,
} from '../../../shared/schemas.ts';
import { clip } from '../../lib/prompt.ts';
import type { PlacesProvider } from '../../types.ts';
import { oneLine } from './text.ts';

export function findStop(
  itinerary: Itinerary | undefined,
  activityId: string,
): { activity: Activity; day: DayPlan } | undefined {
  for (const day of itinerary?.days ?? []) {
    const activity = day.activities.find((a) => a.id === activityId);
    if (activity) return { activity, day };
  }
  return undefined;
}

const points = (activities: Activity[]) => activities.flatMap((a) => (a.coordinates ? [a.coordinates] : []));

export function dayCenter(day: DayPlan | undefined): LatLng | undefined {
  return (day && centroid(points(day.activities))) ?? undefined;
}

export function tripCenter(itinerary: Itinerary | undefined): LatLng | undefined {
  if (!itinerary) return undefined;
  return (
    itinerary.center ??
    centroid(points(itinerary.days.flatMap((d) => d.activities))) ??
    itinerary.logistics.accommodation.coordinates
  );
}

/**
 * Whether opening hours may be quoted to the model. Google's own hours may not: there the model only
 * learns whether a place is open at the planned time. In `reference` mode hours come from open data.
 */
export function hoursAreOpenData(places: Pick<PlacesProvider, 'id' | 'content'>): boolean {
  return places.id !== 'google' || places.content === 'reference';
}

/** A warning message as the model may read it. */
export function modelWarning(warning: ActivityWarning, openData: boolean): string {
  if (warning.code === 'closed' && !openData) return 'Closed at the planned time.';
  return oneLine(warning.message, 180);
}

export interface TripViewOptions {
  preferences?: TravelPreferences;
  selectedDayNumber?: number;
  selectedActivityId?: string;
  now?: { date: string; time: string };
  openData: boolean;
  maxChars?: number;
}

const clean = (text: string, max: number) => oneLine(text, max).replaceAll('|', '/');

function stopLine(activity: Activity, currency: string, detailed: boolean, openData: boolean): string {
  const start = tryParseTime(activity.time);
  const end = start === null ? activity.time : addMinutesToTime(activity.time, activity.durationMinutes);
  const flags = [
    activity.isLocked ? 'locked' : '',
    activity.isMandatory ? 'must-visit' : '',
    activity.verification === 'verified' ? '' : 'unverified',
    activity.feedback === 'neutral' ? '' : `${activity.feedback}d`,
    detailed && activity.bookingRequired ? 'booking required' : '',
  ].filter(Boolean);
  const parts = [
    `- [${oneLine(activity.id, 120)}] ${activity.time}-${end} ${clean(activity.title, 100)}`,
    activity.type,
    flags.join(', '),
    detailed && activity.estimatedCost > 0 ? formatMoney(activity.estimatedCost, currency, 'en-US') : '',
  ];
  const warnings = (activity.warnings ?? []).filter((w) => w.code !== 'unverified_place');
  if (detailed && warnings.length > 0) {
    parts.push(`! ${warnings.map((w) => `${w.code}: ${modelWarning(w, openData)}`).join('; ')}`);
  }
  return parts.filter((part, index) => index < 2 || part).join(' | ');
}

function header(itinerary: Itinerary, opts: TripViewOptions): string[] {
  const budget = computeBudget(itinerary);
  const money = (amount: number) => formatMoney(amount, budget.currency, 'en-US');
  const { arrival, departure, accommodation } = itinerary.logistics;
  const transfer = (t: typeof arrival) => [t.type, clean(t.location, 60), t.time].filter(Boolean).join(' ');
  const stay = [accommodation.name, accommodation.address]
    .map((text) => clean(text, 80))
    .filter(Boolean)
    .join(', ');
  const selected = opts.selectedActivityId ? findStop(itinerary, opts.selectedActivityId) : undefined;

  const lines = [
    `Destination: ${clean(itinerary.destination, 120)}`,
    `Travelers: ${itinerary.travelers ?? 'unknown'} · Currency: ${clean(itinerary.currency, 8)}${
      itinerary.timeZone ? ` · Time zone: ${clean(itinerary.timeZone, 40)}` : ''
    }`,
    budget.hasBudget
      ? `Budget: ${money(itinerary.totalBudget)} · planned ${money(budget.total)} · remaining ${money(budget.remaining)}`
      : `Budget: none set · planned ${money(budget.total)}`,
    `Arrival: ${transfer(arrival)} · Departure: ${transfer(departure)}`,
    stay ? `Stay: ${stay}` : '',
    itinerary.interests?.length ? `Interests: ${clean(itinerary.interests.join(', '), 200)}` : '',
    itinerary.notes ? `Trip brief: ${clean(itinerary.notes, 300)}` : '',
    opts.selectedDayNumber ? `Selected day: ${opts.selectedDayNumber}` : '',
  ];
  if (selected) {
    const { activity, day } = selected;
    lines.push(
      `Selected stop: [${oneLine(activity.id, 120)}] ${clean(activity.title, 100)} on day ${day.dayNumber}`,
      activity.description ? `  About: ${clean(activity.description, 240)}` : '',
      activity.location ? `  Area: ${clean(activity.location, 120)}` : '',
      activity.userNotes ? `  Traveler's note: ${clean(activity.userNotes, 160)}` : '',
    );
  }
  return lines.filter(Boolean);
}

/**
 * The trip as prompt text. Days other than the selected one lose their detail first when the whole
 * does not fit.
 */
export function renderTrip(itinerary: Itinerary, opts: TripViewOptions): string {
  const result = validateItinerary(itinerary, { preferences: opts.preferences, now: opts.now });
  const checked = mergeWarnings(itinerary, result);
  const maxChars = opts.maxChars ?? 24_000;

  const render = (detailAll: boolean) => {
    const lines = header(checked, opts);
    for (const day of checked.days) {
      const detailed = detailAll || day.dayNumber === opts.selectedDayNumber;
      const weekday = isValidDate(day.date) ? `${formatDate(day.date, 'en-US', { weekday: 'short' })} ` : '';
      const title = day.title ? ` · ${clean(day.title, 80)}` : '';
      lines.push('', `Day ${day.dayNumber} · ${weekday}${day.date}${title}`);
      for (const activity of day.activities) {
        lines.push(stopLine(activity, checked.currency, detailed, opts.openData));
      }
      if (detailed && day.activities.length > 0) {
        const free = findFreeSlots(day, { minMinutes: 60 })
          .slice(0, 3)
          .map((slot) => `${slot.start}-${slot.end}`);
        if (free.length > 0) lines.push(`  Free: ${free.join(', ')}`);
      }
    }
    if (result.trip.length > 0) {
      lines.push('', 'Trip warnings:');
      for (const warning of result.trip.slice(0, 8)) lines.push(`* ${modelWarning(warning, opts.openData)}`);
    }
    return lines.join('\n');
  };

  const full = render(true);
  return full.length <= maxChars ? full : clip(render(false), maxChars);
}

export interface ViewedStop {
  id: string;
  time: string;
  title: string;
  type: string;
  isLocked: boolean;
  isMandatory: boolean;
}

export interface ViewedTrip {
  destination?: string;
  stay?: string;
  selectedDayNumber?: number;
  selectedActivityId?: string;
  days: { dayNumber: number; date: string; stops: ViewedStop[] }[];
}

/** Reads `renderTrip` output back; the scripted demo agent has nothing else to go on. */
export function readTripView(text: string): ViewedTrip {
  const trip: ViewedTrip = { days: [] };
  for (const line of text.split('\n')) {
    const day = /^Day (\d+) · (?:\w+ )?(\d{4}-\d{2}-\d{2})/.exec(line);
    if (day) {
      trip.days.push({ dayNumber: Number(day[1]), date: day[2] ?? '', stops: [] });
      continue;
    }
    if (line.startsWith('- [')) {
      const [head = '', type = '', flags = ''] = line.split(' | ');
      const stop = /^- \[(.+?)\] (\d\d:\d\d)-\S+ (.*)$/.exec(head);
      if (stop) {
        trip.days.at(-1)?.stops.push({
          id: stop[1] ?? '',
          time: stop[2] ?? '',
          title: stop[3] ?? '',
          type,
          isLocked: flags.split(', ').includes('locked'),
          isMandatory: flags.split(', ').includes('must-visit'),
        });
      }
      continue;
    }
    if (line.startsWith('Destination: ')) trip.destination = line.slice('Destination: '.length);
    if (line.startsWith('Stay: ')) trip.stay = line.slice('Stay: '.length);
    const selectedDay = /^Selected day: (\d+)/.exec(line);
    if (selectedDay) trip.selectedDayNumber = Number(selectedDay[1]);
    const selectedStop = /^Selected stop: \[(.+?)\]/.exec(line);
    if (selectedStop) trip.selectedActivityId = selectedStop[1];
  }
  return trip;
}
