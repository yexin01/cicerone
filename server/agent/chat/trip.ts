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
import { centroid, haversineMeters } from '../../../shared/engine/geo.ts';
import { getSelectedOption } from '../../../shared/engine/transport.ts';
import { formatMoney } from '../../../shared/format.ts';
import type {
  Activity,
  ActivityWarning,
  DayPlan,
  Itinerary,
  LatLng,
  TransportOption,
  TravelPreferences,
} from '../../../shared/schemas.ts';
import { clip } from '../../lib/prompt.ts';
import type { PlacesProvider } from '../../types.ts';
import { dayWindow, travelDayWindow, windowPreferences } from '../planner/context.ts';
import { CITY_RADIUS_METERS } from '../planner/areas.ts';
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

const located = (days: DayPlan[]) =>
  days.flatMap((day) => day.activities.flatMap((a) => (a.coordinates ? [a.coordinates] : [])));

/** Further than this from every place it is the middle of, a point is on the way between two towns. */
const AMONG_METERS = 15_000;

/** The middle of some places, or the one nearest to it where the middle is near none. */
function middleOf(places: LatLng[]): LatLng | undefined {
  const middle = centroid(places);
  if (!middle) return undefined;
  const [nearest] = places
    .map((place) => ({ place, meters: haversineMeters(middle, place) }))
    .sort((a, b) => a.meters - b.meters);
  return nearest && nearest.meters > AMONG_METERS ? nearest.place : middle;
}

const severalCities = ({ days }: Itinerary) => new Set(days.flatMap((d) => d.city ?? [])).size > 1;

/** Where a trip to one city is. A trip through several is in no one place. */
export function tripCenter(itinerary: Itinerary | undefined): LatLng | undefined {
  if (!itinerary || severalCities(itinerary)) return undefined;
  const { center, days, logistics } = itinerary;
  const stops = located(days);
  // a trip to "Italy" that stays in Rome has its center in the middle of Italy
  const near = (stop: LatLng) => center && haversineMeters(center, stop) <= CITY_RADIUS_METERS;
  if (center && (stops.length === 0 || stops.some(near))) return center;
  return middleOf(stops) ?? logistics.accommodation.coordinates;
}

/** Where a day is spent, as far as the trip tells: around its stops, or those of its city's other days. */
export function dayCenter(itinerary: Itinerary | undefined, day: DayPlan | undefined): LatLng | undefined {
  if (!itinerary || !day) return tripCenter(itinerary);
  const sameCity = itinerary.days.filter((d) => d.city !== undefined && d.city === day.city);
  return middleOf(located([day])) ?? middleOf(located(sameCity)) ?? tripCenter(itinerary);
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
/** Said of what the trip leaves open, so that the model does not fill it in. */
const NOT_KNOWN = 'not known';

/** A way of traveling in a sentence: "12 min on foot". */
export const BY_MODE: Record<TransportOption['mode'], string> = {
  walk: 'on foot',
  transit: 'by public transport',
  drive: 'by car',
  taxi: 'by taxi',
  bicycle: 'by bike',
  other: 'by other means',
};

export const endOf = ({ time, durationMinutes }: Activity) =>
  tryParseTime(time) === null ? time : addMinutesToTime(time, durationMinutes);

/** The way to the next stop, as the plan has it. */
function onward({ leg }: Activity): string {
  const option = getSelectedOption(leg);
  if (!option) return '';
  const about = option.source === 'estimate' ? 'about ' : '';
  return `then ${about}${Math.ceil(option.durationMinutes)} min ${BY_MODE[option.mode]}`;
}

interface StopView {
  currency: string;
  /** All that is known of the stop, or only what and when it is. */
  detailed: boolean;
  openData: boolean;
  /** The last check of its opening hours found none, so there is no use in looking again. */
  hoursUnknown: boolean;
}

function stopLine(activity: Activity, { currency, detailed, openData, hoursUnknown }: StopView): string {
  const flags = [
    activity.isLocked ? 'locked' : '',
    activity.isMandatory ? 'must-visit' : '',
    activity.timeChosen ? 'hour set by the traveler' : '',
    activity.verification === 'verified' ? '' : 'unverified',
    activity.feedback === 'neutral' ? '' : `${activity.feedback}d`,
    detailed && activity.bookingRequired ? 'booking required' : '',
    detailed && hoursUnknown ? 'opening hours not known' : '',
  ].filter(Boolean);
  const parts = [
    `- [${oneLine(activity.id, 120)}] ${activity.time}-${endOf(activity)} ${clean(activity.title, 100)}`,
    activity.type,
    flags.join(', '),
    detailed && activity.estimatedCost > 0 ? formatMoney(activity.estimatedCost, currency, 'en-US') : '',
  ];
  const warnings = (activity.warnings ?? []).filter((w) => w.code !== 'unverified_place');
  if (detailed && warnings.length > 0) {
    parts.push(`! ${warnings.map((w) => `${w.code}: ${modelWarning(w, openData)}`).join('; ')}`);
  }
  if (detailed) parts.push(onward(activity));
  return parts.filter((part, index) => index < 2 || part).join(' | ');
}

function header(itinerary: Itinerary, opts: TripViewOptions): string[] {
  const budget = computeBudget(itinerary);
  const money = (amount: number) => formatMoney(amount, budget.currency, 'en-US');
  const { arrival, departure, accommodation } = itinerary.logistics;
  // every trip has a kind of transfer; without a place or a time it is only the default
  const transfer = ({ type, location, time }: typeof arrival) => {
    const where = clean(location, 60);
    if (!where && !time) return NOT_KNOWN;
    return time ? [type, where, time].filter(Boolean).join(' ') : `${type} ${where}, time ${NOT_KNOWN}`;
  };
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
    `Stay: ${stay || NOT_KNOWN}`,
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

/** The hours of a day nothing is planned in, within the traveler's day, arrival and departure. */
function freeTime(itinerary: Itinerary, day: DayPlan, opts: TripViewOptions): string {
  const { now } = opts;
  if (now && day.date < now.date) return '';
  const window = travelDayWindow(
    dayWindow(opts.preferences ?? {}),
    itinerary.logistics,
    day.dayNumber,
    itinerary.days.map((d) => d.dayNumber),
  );
  if (now && day.date === now.date) window.start = Math.max(window.start, tryParseTime(now.time) ?? 0);
  if (window.start >= window.end) return '';
  return findFreeSlots(day, { ...windowPreferences(window), minMinutes: 60 })
    .slice(0, 3)
    .map((slot) => `${slot.start}-${slot.end}`)
    .join(', ');
}

/** How much is said of a day: its stops with all we know, its stops alone, or how many there are. */
type Detail = 'full' | 'stops' | 'count';

function dayLines(
  itinerary: Itinerary,
  day: DayPlan,
  detail: Detail,
  opts: TripViewOptions & { withoutHours: ReadonlySet<string> },
): string[] {
  const stops = day.activities.length;
  const heading = [
    `Day ${day.dayNumber}`,
    isValidDate(day.date) ? `${formatDate(day.date, 'en-US', { weekday: 'short' })} ${day.date}` : day.date,
    day.city ? `in ${clean(day.city, 40)}` : '',
    day.title ? clean(day.title, 80) : '',
    detail === 'count' && stops > 0 ? `${stops} ${stops === 1 ? 'stop' : 'stops'}, not listed here` : '',
    detail === 'count' && stops === 0 ? 'nothing planned yet' : '',
  ];
  const lines = ['', heading.filter(Boolean).join(' · ')];
  if (detail === 'count') return lines;

  for (const activity of day.activities) {
    lines.push(
      stopLine(activity, {
        currency: itinerary.currency,
        detailed: detail === 'full',
        openData: opts.openData,
        hoursUnknown: opts.withoutHours.has(activity.id),
      }),
    );
  }
  // an empty day is one to be filled: how much time it has is then the question
  const free = detail === 'full' || stops === 0 ? freeTime(itinerary, day, opts) : '';
  if (stops === 0) lines.push(`  Nothing planned yet. Free: ${free || 'none'}`);
  else if (free) lines.push(`  Free: ${free}`);
  return lines;
}

/** The day a question is most likely about. */
export function dayInView(
  { days }: Itinerary,
  view: { selectedDayNumber?: number; selectedActivityId?: string; today?: string },
): DayPlan | undefined {
  return (
    days.find((day) => day.dayNumber === view.selectedDayNumber) ??
    days.find((day) => day.activities.some((a) => a.id === view.selectedActivityId)) ??
    days.find((day) => day.date === view.today) ??
    days[0]
  );
}

/**
 * The trip as prompt text. When the whole does not fit, the days that are not in view lose their
 * detail first. In a very long trip only the days around the one in view list their stops; the others
 * say how many they have, so that the model knows what it cannot see.
 */
export function renderTrip(itinerary: Itinerary, options: TripViewOptions): string {
  const isUnknown = (a: Activity) => a.warnings?.some((w) => w.code === 'hours_unknown') ?? false;
  const stops = itinerary.days.flatMap((day) => day.activities);
  const opts = { ...options, withoutHours: new Set(stops.filter(isUnknown).map((a) => a.id)) };
  const result = validateItinerary(itinerary, { preferences: opts.preferences, now: opts.now });
  const checked = mergeWarnings(itinerary, result);
  const maxChars = opts.maxChars ?? 24_000;
  const { days } = checked;

  const before = header(checked, opts);
  const after =
    result.trip.length > 0
      ? ['', 'Trip warnings:', ...result.trip.slice(0, 8).map((w) => `* ${modelWarning(w, opts.openData)}`)]
      : [];
  const text = (shown: string[][]) => [...before, ...shown.flat(), ...after].join('\n');

  const full = text(days.map((day) => dayLines(checked, day, 'full', opts)));
  if (full.length <= maxChars) return full;

  const inView = dayInView(checked, { ...opts, today: opts.now?.date });
  const listed = days.map((day) => dayLines(checked, day, day === inView ? 'full' : 'stops', opts));
  const allStops = text(listed);
  if (allStops.length <= maxChars) return allStops;

  const size = (lines: string[]) => lines.reduce((sum, line) => sum + line.length + 1, 0);
  const shown = days.map((day) => dayLines(checked, day, 'count', opts));
  const at = days.findIndex((day) => day === inView);
  const nearestFirst = days.map((_, i) => i).sort((a, b) => Math.abs(a - at) - Math.abs(b - at));
  let used = text(shown).length;
  for (const i of nearestFirst) {
    const [now = [], next = []] = [shown[i], listed[i]];
    used += size(next) - size(now);
    if (used > maxChars) break;
    shown[i] = next;
  }
  return clip(text(shown), maxChars);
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
    if (line.startsWith('Stay: ') && line !== `Stay: ${NOT_KNOWN}`) trip.stay = line.slice('Stay: '.length);
    const selectedDay = /^Selected day: (\d+)/.exec(line);
    if (selectedDay) trip.selectedDayNumber = Number(selectedDay[1]);
    const selectedStop = /^Selected stop: \[(.+?)\]/.exec(line);
    if (selectedStop) trip.selectedActivityId = selectedStop[1];
  }
  return trip;
}
