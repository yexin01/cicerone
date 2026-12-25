/**
 * What the Trip Health panel says: the findings by severity and day, which checks ran and how far,
 * and a one-line verdict that never claims more than was actually checked.
 */

import type { TripWarnings } from '../../../lib/stores/trips.ts';
import { countLabel } from '../../../lib/trip/labels.ts';
import { allStops, type Stop } from '../../../lib/trip/selectors.ts';
import { hopsOf } from '../../../lib/trip/itinerary.ts';
import { computeBudget } from '../../../../shared/engine/budget.ts';
import { getSelectedOption, walkLimitMinutes } from '../../../../shared/engine/transport.ts';
import { formatDate, tryParseTime } from '../../../../shared/engine/time.ts';
import { formatMoney } from '../../../../shared/format.ts';
import { paceSettings } from '../../../../shared/personalization.ts';
import type {
  Activity,
  ActivityWarning,
  ActivityWarningCode,
  Itinerary,
  TravelPreferences,
} from '../../../../shared/schemas.ts';
import { sameVisit, type ActivityCheckDetails, type CheckSubject } from '../../../lib/trip/hydrate.ts';

/* Findings ------------------------------------------------------------- */

export interface Item {
  key: string;
  warning: ActivityWarning;
  /** Absent for findings about the trip or a day as a whole. */
  stop?: Stop;
  dayNumber: number | null;
}

export interface DayGroup {
  /** `null`: the trip as a whole. */
  dayNumber: number | null;
  date: string | undefined;
  items: Item[];
}

const RANK = { error: 0, warn: 1, info: 2 } as const;
/** Day-level advice has no code of its own; the validator starts the sentence with the day. */
const ABOUT_DAY = /^Day (\d+) /;

export function findingsOf(trip: Itinerary, warnings: TripWarnings): Item[] {
  const whole = warnings.trip.map((warning): Item => {
    const day = Number(ABOUT_DAY.exec(warning.message)?.[1] ?? Number.NaN);
    return {
      key: `trip|${warning.code}|${warning.message}`,
      warning,
      dayNumber: trip.days.some((d) => d.dayNumber === day) ? day : null,
    };
  });
  const stops = allStops(trip).flatMap((stop) =>
    (warnings.byActivity[stop.activity.id] ?? [])
      // A clash with a locked stop is reported twice in the same words; it is one finding.
      .filter((warning, i, all) => all.findIndex((w) => w.message === warning.message) === i)
      .map((warning): Item => ({
        key: `${stop.activity.id}|${warning.code}|${warning.message}`,
        warning,
        stop,
        dayNumber: stop.dayNumber,
      })),
  );
  return [...whole, ...stops];
}

/** Trip-wide findings first, then each day in order; within a day the most serious first. */
export function groupByDay(trip: Itinerary, items: readonly Item[]): DayGroup[] {
  const order = [null, ...trip.days.map((d) => d.dayNumber)];
  return order.flatMap((dayNumber) => {
    const found = items
      .filter((item) => item.dayNumber === dayNumber)
      .sort(
        (a, b) =>
          RANK[a.warning.severity] - RANK[b.warning.severity] ||
          (a.stop?.index ?? -1) - (b.stop?.index ?? -1),
      );
    if (found.length === 0) return [];
    const date = trip.days.find((d) => d.dayNumber === dayNumber)?.date;
    return [{ dayNumber, date, items: found }];
  });
}

export const needsAttention = (item: Item): boolean => item.warning.severity !== 'info';

/* Places and opening hours -------------------------------------------- */

const NOT_A_PLACE: ReadonlySet<Activity['type']> = new Set<Activity['type']>([
  'logistics',
  'blocked',
  'transport',
  'custom',
]);

/** Stops that stand for somewhere to go (the set the server looks up). */
export const placeStops = (trip: Itinerary): Stop[] =>
  allStops(trip).filter((s) => s.activity.place !== undefined || !NOT_A_PLACE.has(s.activity.type));

export interface Places {
  total: number;
  verified: number;
  /** Located, but the name could not be compared. */
  ambiguous: number;
  /** Where the matched places come from. */
  sources: string[];
  /** All of them are the demo's made-up places, which nobody should take for real ones. */
  sample: boolean;
}

const PROVIDER_NAMES = {
  google: 'Google Maps',
  osm: 'OpenStreetMap',
  wikipedia: 'Wikipedia',
  mock: 'demo data',
} as const;

export function placesOf(trip: Itinerary): Places {
  const stops = placeStops(trip);
  const providers = new Set(stops.flatMap((s) => (s.activity.place ? [s.activity.place.provider] : [])));
  return {
    total: stops.length,
    verified: stops.filter((s) => s.activity.verification === 'verified').length,
    ambiguous: stops.filter((s) => s.activity.verification === 'ambiguous').length,
    sources: [...providers].map((provider) => PROVIDER_NAMES[provider]),
    sample: providers.size === 1 && providers.has('mock'),
  };
}

export interface HoursState {
  /**
   * `session`: checked while this page was open. `stored`: checked earlier, the findings saved with
   * the trip. `none`: nothing to go on.
   */
  basis: 'session' | 'stored' | 'none';
  total: number;
  /** Stops whose hours answer for their current time. */
  checked: number;
  /** Checked, but the provider publishes no hours for them. */
  unpublished: number;
  /** Changed since they were checked. */
  moved: number;
  /** `stored`: when the places were verified. */
  verifiedAt: string | undefined;
  /** `stored`: the plan was edited after that. */
  editedSince: boolean;
}

/** Verification older than this is repeated when a trip is opened. */
const STORED_MAX_AGE_MS = 7 * 86_400_000;
/** Saving a new trip stamps it a moment after it was verified; that is not an edit. */
const SAVE_GRACE_MS = 60_000;

export function hoursState(
  trip: Itinerary,
  checks: Readonly<Record<string, ActivityCheckDetails>>,
  subjects: Readonly<Record<string, CheckSubject>> | undefined,
  now: number,
): HoursState {
  const stops = placeStops(trip);
  const base = {
    total: stops.length,
    checked: 0,
    unpublished: 0,
    moved: 0,
    verifiedAt: undefined as string | undefined,
    editedSince: false,
  };

  if (subjects && Object.keys(checks).length > 0) {
    for (const { activity, date } of stops) {
      const check = checks[activity.id];
      const subject = subjects[activity.id];
      if (!check || !subject || !sameVisit(subject, date, activity)) {
        if (subject) base.moved += 1;
        continue;
      }
      if (check.openAtScheduledTime === undefined) base.unpublished += 1;
      else base.checked += 1;
    }
    return { ...base, basis: 'session' };
  }

  // What was found is saved with the trip, except Google's hours, which may not be stored.
  const verified = Date.parse(trip.verifiedAt ?? '');
  const google = stops.some((s) => s.activity.place?.provider === 'google');
  if (!google && now - verified <= STORED_MAX_AGE_MS) {
    const unpublished = stops.filter((s) =>
      s.activity.warnings?.some((w) => w.code === 'hours_unknown'),
    ).length;
    return {
      ...base,
      basis: 'stored',
      checked: stops.filter((s) => s.activity.place).length - unpublished,
      unpublished,
      verifiedAt: trip.verifiedAt,
      editedSince: Date.parse(trip.updatedAt ?? '') - verified > SAVE_GRACE_MS,
    };
  }
  return { ...base, basis: 'none', verifiedAt: trip.verifiedAt };
}

/* Travel ---------------------------------------------------------------- */

export interface TravelState {
  journeys: number;
  known: number;
  /** Journeys whose time is a straight-line or model estimate. */
  estimated: number;
  demo: boolean;
}

export function travelState(trip: Itinerary): TravelState {
  const hops = hopsOf(trip);
  const sources = hops.flatMap((hop) => {
    const option = getSelectedOption(hop.from.leg);
    return option ? [option.source] : [];
  });
  return {
    journeys: hops.length,
    known: sources.length,
    estimated: sources.filter((s) => s === 'estimate' || s === 'llm').length,
    demo: sources.includes('mock'),
  };
}

/* The checks ----------------------------------------------------------- */

export type CheckStatus = 'passed' | 'found' | 'partial' | 'not_checked';

export interface CheckLine {
  id:
    | 'places'
    | 'hours'
    | 'timing'
    | 'travel'
    | 'window'
    | 'logistics'
    | 'walking'
    | 'pace'
    | 'budget'
    | 'weather'
    | 'holidays';
  label: string;
  status: CheckStatus;
  detail: string;
}

export interface CheckInput {
  trip: Itinerary;
  items: readonly Item[];
  preferences: TravelPreferences;
  places: Places;
  hours: HoursState;
  travel: TravelState;
  weather: { days: number; kinds: { forecast: number; climate: number; observed: number }; concerns: number };
  /** Undefined until the destination brief has been read. */
  holidays: number | undefined;
}

const has = (items: readonly Item[], codes: ActivityWarningCode[], match?: RegExp) =>
  items.some(
    (i) =>
      codes.includes(i.warning.code) &&
      i.warning.severity !== 'info' &&
      (!match || match.test(i.warning.message)),
  );

const found = (problem: boolean): CheckStatus => (problem ? 'found' : 'passed');

function hoursLine(hours: HoursState, items: readonly Item[]): CheckLine {
  const line = (status: CheckStatus, detail: string): CheckLine => ({
    id: 'hours',
    label: 'Opening hours',
    status,
    detail,
  });
  const closed = items.some((i) => i.warning.code === 'closed');
  if (hours.basis === 'none') {
    return line('not_checked', 'Not checked in this session. Re-check to compare them with your times.');
  }
  if (hours.basis === 'stored') {
    const when = formatDate((hours.verifiedAt ?? '').slice(0, 10), undefined, {
      day: 'numeric',
      month: 'short',
    });
    const notes = [
      `Checked on ${when}.`,
      hours.unpublished > 0 ? `Not published for ${countLabel(hours.unpublished, 'stop')}.` : '',
      hours.editedSince ? 'The plan has changed since.' : '',
    ].filter(Boolean);
    return line(closed ? 'found' : hours.editedSince ? 'partial' : 'passed', notes.join(' '));
  }
  const notes = [
    `Compared with your planned time for ${hours.checked} of ${countLabel(hours.total, 'stop')}.`,
    hours.unpublished > 0 ? `Not published for ${hours.unpublished}.` : '',
    hours.moved > 0 ? `${countLabel(hours.moved, 'stop')} changed since the check.` : '',
  ].filter(Boolean);
  const status = closed
    ? 'found'
    : hours.moved > 0 || hours.checked + hours.unpublished < hours.total
      ? 'partial'
      : hours.unpublished > 0
        ? 'partial'
        : 'passed';
  return line(status, notes.join(' '));
}

function travelLine(travel: TravelState, items: readonly Item[]): CheckLine {
  const problem = has(items, ['tight_connection', 'far_from_previous']);
  const line = (status: CheckStatus, detail: string): CheckLine => ({
    id: 'travel',
    label: 'Travel between stops',
    status,
    detail,
  });
  if (travel.journeys === 0) return line('passed', 'There is nothing to travel between.');
  const missing = travel.journeys - travel.known;
  if (travel.known === 0) return line('not_checked', 'Travel times have not been worked out yet.');
  if (missing > 0) {
    return line(
      problem ? 'found' : 'partial',
      `Travel times for ${travel.known} of ${countLabel(travel.journeys, 'journey')}.`,
    );
  }
  if (travel.estimated > 0) {
    return line(
      problem ? 'found' : 'partial',
      `${countLabel(travel.estimated, 'journey')} estimated from straight-line distance.`,
    );
  }
  return line(
    found(problem),
    `${countLabel(travel.journeys, 'journey')} compared with the gaps in your days${travel.demo ? ', using demo travel times' : ''}.`,
  );
}

export function checksOf(input: CheckInput): CheckLine[] {
  const { trip, items, preferences, places, weather } = input;
  const unmatched = places.total - places.verified;
  const { arrival, departure } = trip.logistics;
  const arrives = tryParseTime(arrival.time) !== null;
  const leaves = tryParseTime(departure.time) !== null;
  const budget = computeBudget(trip);
  const money = (amount: number) => formatMoney(amount, budget.currency);
  const walk = walkLimitMinutes(preferences, 30);
  const pace = preferences.pace ? paceSettings(preferences.pace) : null;

  const placesDetail = [
    `${places.verified} of ${places.total} matched.`,
    places.ambiguous > 0 ? `${places.ambiguous} located, name not compared.` : '',
    unmatched - places.ambiguous > 0 ? `${unmatched - places.ambiguous} not matched.` : '',
  ].filter(Boolean);

  const windowDetail =
    preferences.dayStart || preferences.dayEnd
      ? `Stops between ${preferences.dayStart ?? 'the morning'} and ${preferences.dayEnd ?? 'midnight'}.`
      : 'No start or end of day set, so only finishes past midnight are flagged.';

  const weatherParts = [
    weather.kinds.forecast ? `forecast for ${countLabel(weather.kinds.forecast, 'day')}` : '',
    weather.kinds.climate ? `typical weather for ${countLabel(weather.kinds.climate, 'day')}` : '',
    weather.kinds.observed ? `records for ${countLabel(weather.kinds.observed, 'day')}` : '',
  ].filter(Boolean);
  const weatherMissing = trip.days.length - weather.days;

  return [
    {
      id: 'places',
      label: places.sample ? 'Sample places' : 'Real places',
      status: places.total === 0 || unmatched === 0 ? 'passed' : 'partial',
      detail: placesDetail.join(' '),
    },
    hoursLine(input.hours, items),
    {
      id: 'timing',
      label: 'Overlaps and locked stops',
      status: found(has(items, ['overlap', 'locked_conflict'])),
      detail: 'Every stop compared with the others on its day.',
    },
    travelLine(input.travel, items),
    {
      id: 'window',
      label: 'Hours of your day',
      status: found(has(items, ['outside_day_window'], /your day|past midnight/)),
      detail: windowDetail,
    },
    {
      id: 'logistics',
      label: 'Arrival and departure',
      status:
        arrives || leaves
          ? found(has(items, ['outside_day_window'], /you arrive|too close to/))
          : 'not_checked',
      detail:
        arrives && leaves
          ? `Room after your ${arrival.type} at ${arrival.time} and before your ${departure.type} at ${departure.time}.`
          : arrives
            ? `Room after your ${arrival.type} at ${arrival.time}. No departure time set.`
            : leaves
              ? `Room before your ${departure.type} at ${departure.time}. No arrival time set.`
              : 'No arrival or departure times are set for this trip.',
    },
    {
      id: 'walking',
      label: 'Walking limit',
      status: found(has(items, ['far_from_previous'])),
      detail: `Walks over ${walk} min are flagged${preferences.maxWalkMinutes || preferences.mobility ? ', from your preferences' : ''}.`,
    },
    {
      id: 'pace',
      label: 'Pace',
      status: pace
        ? items.some((i) => /^Day \d+ has \d+ stops/.test(i.warning.message))
          ? 'found'
          : 'passed'
        : 'not_checked',
      detail: pace
        ? `A ${pace.label.toLowerCase()} pace: up to ${pace.maxActivitiesPerDay} stops a day.`
        : 'No pace chosen for this trip or in your profile.',
    },
    {
      id: 'budget',
      label: 'Budget',
      status: budget.hasBudget ? found(budget.overBudget) : 'not_checked',
      detail: budget.hasBudget
        ? `Expected ${money(budget.total)} of ${money(trip.totalBudget)}.`
        : 'No budget set.',
    },
    {
      id: 'weather',
      label: 'Weather',
      status:
        weather.days === 0
          ? 'not_checked'
          : weather.concerns > 0
            ? 'found'
            : weatherMissing > 0
              ? 'partial'
              : 'passed',
      detail:
        weather.days === 0
          ? 'No weather for this trip yet.'
          : `Looked at the ${weatherParts.join(', ')}.${weatherMissing > 0 ? ` None for ${countLabel(weatherMissing, 'day')}.` : ''}`,
    },
    {
      id: 'holidays',
      label: 'Public holidays',
      status: input.holidays === undefined ? 'not_checked' : input.holidays > 0 ? 'found' : 'passed',
      detail:
        input.holidays === undefined
          ? 'Looked up with the destination brief, which has not been opened yet.'
          : input.holidays > 0
            ? `${countLabel(input.holidays, 'holiday')} during your dates.`
            : 'None listed for your dates.',
    },
  ];
}

/* The verdict ------------------------------------------------------------ */

export interface Verdict {
  tone: 'success' | 'warning' | 'danger' | 'neutral';
  headline: string;
  detail: string;
  /** Places, hours and travel were all checked. */
  complete: boolean;
}

/** The checks without which "no problems" would not mean much. */
const ESSENTIAL: ReadonlySet<CheckLine['id']> = new Set<CheckLine['id']>(['places', 'hours', 'travel']);

export function verdictOf(items: readonly Item[], checks: readonly CheckLine[], sample = false): Verdict {
  const errors = items.filter((i) => i.warning.severity === 'error').length;
  const warnings = items.filter((i) => i.warning.severity === 'warn').length;
  const notes = items.length - errors - warnings;
  const incomplete = checks.filter(
    (c) => ESSENTIAL.has(c.id) && (c.status === 'not_checked' || c.status === 'partial'),
  );
  const complete = incomplete.length === 0;
  const gaps = incomplete.map((c) => c.label.toLowerCase()).join(', ');
  const noted = notes > 0 ? `${countLabel(notes, 'note')} below.` : '';
  const caveat = complete ? '' : `Not fully checked: ${gaps}.`;

  if (errors + warnings > 0) {
    const headline = [
      errors > 0 ? `${countLabel(errors, 'problem')} to fix` : '',
      warnings > 0 ? `${countLabel(warnings, 'thing')} to check` : '',
    ]
      .filter(Boolean)
      .join(', ');
    return {
      tone: errors > 0 ? 'danger' : 'warning',
      headline,
      detail: [noted, caveat].filter(Boolean).join(' '),
      complete,
    };
  }
  if (!complete) {
    return {
      tone: 'neutral',
      headline: 'No problems found so far',
      detail: [caveat, noted].filter(Boolean).join(' '),
      complete,
    };
  }
  return {
    tone: 'success',
    headline: 'Your plan holds up',
    detail: [
      sample
        ? 'Opening hours and travel times fit the demo’s sample data. The places are made up.'
        : 'Places, opening hours and travel times check out.',
      noted,
    ]
      .filter(Boolean)
      .join(' '),
    complete,
  };
}
