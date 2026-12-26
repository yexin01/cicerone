/**
 * Which warning a stop shows first, and the one-tap way out of it. A fix is only offered when a dry
 * run of the same edit shows that it really resolves the warning and harms nothing else.
 */

import { checkOpen, openIntervalsForDate } from '../../../../shared/engine/hours.ts';
import { applyOps } from '../../../../shared/engine/ops.ts';
import { isFixedActivity } from '../../../../shared/engine/schedule.ts';
import {
  MINUTES_PER_DAY,
  addDays,
  isValidDate,
  roundUpMinutes,
  tryParseTime,
} from '../../../../shared/engine/time.ts';
import { getSelectedOption } from '../../../../shared/engine/transport.ts';
import { validateItinerary } from '../../../../shared/engine/validate.ts';
import { formatDuration } from '../../../../shared/format.ts';
import type { ItineraryOp } from '../../../../shared/ops.ts';
import type {
  Activity,
  ActivityWarning,
  ActivityWarningCode,
  DayPlan,
  Itinerary,
  OpeningHours,
  TravelPreferences,
} from '../../../../shared/schemas.ts';
import { tryChange } from '../../../lib/trip/safeChange.ts';
import { clock, daySpans } from './clock.ts';

export type Fix =
  | { kind: 'apply'; text: string; ops: ItineraryOp[]; label: string }
  | { kind: 'move-day'; text: string }
  | { kind: 'alternatives'; text: string };

const RANK = { info: 0, warn: 1, error: 2 } as const;

/** Said by the verification badge and the booking flag, so not repeated as a notice. */
const SHOWN_ELSEWHERE: ReadonlySet<ActivityWarningCode> = new Set<ActivityWarningCode>([
  'unverified_place',
  'booking_recommended',
]);

/**
 * The warnings of a stop, most serious first. One sentence can arrive under two codes (an overlap
 * with a locked stop is also a conflict with it), and is said once.
 */
export function rankWarnings(warnings: ReadonlyArray<ActivityWarning> | undefined): ActivityWarning[] {
  const said = new Set<string>();
  return (warnings ?? [])
    .filter((w) => !SHOWN_ELSEWHERE.has(w.code))
    .sort((a, b) => RANK[b.severity] - RANK[a.severity])
    .filter((w) => !said.has(w.message) && Boolean(said.add(w.message)));
}

export interface FixContext {
  trip: Itinerary;
  day: DayPlan;
  activity: Activity;
  warning: ActivityWarning;
  /** Live opening hours of the stop's place, where known. */
  hours?: OpeningHours | undefined;
  preferences?: TravelPreferences | undefined;
}

const PERMANENT = /closed permanently/i;
const OPENS_AT = /it opens at (\d{1,2}:\d{2})/;
const CLOSES_AT = /closes at (\d{1,2}:\d{2})/;

interface Outcome {
  start: number;
  warnings: ActivityWarning[];
}

/** What the plan would look like after an edit: the stop's new start and what is still wrong. */
function dryRun(context: FixContext, ops: ItineraryOp[]): Outcome | null {
  const { trip, activity, hours, preferences } = context;
  const options = preferences ? { preferences } : {};
  const result = applyOps(trip, ops, options);
  if (result.errors.length > 0) return null;
  const placeId = activity.place?.id;
  const checked = validateItinerary(result.itinerary, {
    ...options,
    ...(hours && placeId ? { hoursByPlaceId: { [placeId]: hours } } : {}),
  });
  for (const day of result.itinerary.days) {
    const index = day.activities.findIndex((a) => a.id === activity.id);
    if (index === -1) continue;
    const span = daySpans(day.activities)[index];
    return span ? { start: span.start, warnings: checked.byActivity[activity.id] ?? [] } : null;
  }
  return null;
}

/** The calendar date and clock minute of a position on the day's timeline. */
function calendar(date: string, minutes: number): { date: string; minute: number } {
  return minutes >= MINUTES_PER_DAY && isValidDate(date)
    ? { date: addDays(date, 1), minute: minutes - MINUTES_PER_DAY }
    : { date, minute: minutes };
}

const retime = (activity: Activity, minutes: number): ItineraryOp[] => [
  { op: 'update_activity', activityId: activity.id, patch: { time: clock(minutes) } },
];

/** When the place next takes a visit of this length: later the same day, otherwise earlier. */
function openingFor(context: FixContext, start: number): number | null {
  const { activity, day, hours, warning } = context;
  if (!hours || !isValidDate(day.date)) {
    return tryParseTime(OPENS_AT.exec(warning.message)?.[1]) ?? null;
  }
  const at = calendar(day.date, start);
  const length = activity.durationMinutes;
  const intervals = openIntervalsForDate(hours, at.date);
  const later = intervals.find((i) => Math.max(i.startMin, at.minute) + length <= i.endMin);
  if (later) return Math.max(later.startMin, at.minute);
  return intervals.find((i) => i.startMin + length <= i.endMin)?.startMin ?? null;
}

function stillClosed(context: FixContext, outcome: Outcome): boolean {
  const { day, hours, activity } = context;
  if (!hours) return outcome.warnings.some((w) => w.code === 'closed');
  const at = calendar(day.date, outcome.start);
  return checkOpen(hours, at.date, at.minute, activity.durationMinutes).status !== 'open';
}

function closedFix(context: FixContext, start: number): Fix | null {
  const { activity, warning } = context;
  const protectedStop = isFixedActivity(activity) || activity.isMandatory === true;
  if (PERMANENT.test(warning.message)) {
    return protectedStop ? null : { kind: 'alternatives', text: 'Find alternatives' };
  }
  if (isFixedActivity(activity)) return null;
  const moveDay: Fix = { kind: 'move-day', text: 'Move to another day' };
  const open = openingFor(context, start);
  if (open === null || open === start) return warning.severity === 'error' ? moveDay : null;
  const ops = retime(activity, open);
  const outcome = dryRun(context, ops);
  // Without hours the engine only drops the old warning, so also insist on the promised time.
  if (!outcome || stillClosed(context, outcome) || (!context.hours && outcome.start < open)) return moveDay;
  return {
    kind: 'apply',
    text: `Move to ${clock(outcome.start)}, when it is open`,
    ops: [
      {
        op: 'update_activity',
        activityId: activity.id,
        // A locked stop can push it on, so this asks for the time the button names, and as one the
        // traveler chose: the next edit must not pull it back in front of a closed door.
        patch: { time: clock(outcome.start), timeChosen: true },
      },
    ],
    label: `Move ${activity.title} to ${clock(outcome.start)}`,
  };
}

/** The place shuts during the visit: start earlier if there is room, otherwise leave earlier. */
function closingFix(context: FixContext, start: number, earliest: number): Fix | null {
  const { activity, day, hours, warning } = context;
  if (isFixedActivity(activity)) return null;
  let closes: number | null = null;
  if (hours && isValidDate(day.date)) {
    const at = calendar(day.date, start);
    const check = checkOpen(hours, at.date, at.minute, activity.durationMinutes);
    if (check.status === 'partial' && check.closesAtMin !== undefined) {
      closes = check.closesAtMin + (start - at.minute);
    }
  }
  if (closes === null) {
    const stated = tryParseTime(CLOSES_AT.exec(warning.message)?.[1]);
    if (stated === null) return null;
    closes = stated <= start % MINUTES_PER_DAY ? stated + MINUTES_PER_DAY : stated;
    if (start >= MINUTES_PER_DAY) closes += MINUTES_PER_DAY;
  }

  const sooner = closes - activity.durationMinutes;
  if (sooner >= earliest && sooner < start) {
    const ops = retime(activity, sooner);
    const outcome = dryRun(context, ops);
    if (outcome && outcome.start === sooner && !stillClosed(context, outcome)) {
      return {
        kind: 'apply',
        text: `Start at ${clock(sooner)} instead`,
        ops,
        label: `Move ${activity.title} to ${clock(sooner)}`,
      };
    }
  }
  const length = closes - start;
  if (length < 15 || length >= activity.durationMinutes) return null;
  return {
    kind: 'apply',
    text: `Shorten to ${formatDuration(length)}, until it closes`,
    ops: [{ op: 'update_activity', activityId: activity.id, patch: { durationMinutes: length } }],
    label: `Shorten ${activity.title}`,
  };
}

function connectionFix(context: FixContext, start: number, earliest: number): Fix | null {
  const { activity } = context;
  if (isFixedActivity(activity) || earliest <= start || earliest >= MINUTES_PER_DAY + 5 * 60) return null;
  const ops = retime(activity, earliest);
  const outcome = dryRun(context, ops);
  if (!outcome || outcome.start <= start) return null;
  if (outcome.warnings.some((w) => w.code === 'tight_connection' || w.code === 'overlap')) return null;
  return {
    kind: 'apply',
    text: `Shift later to ${clock(outcome.start)}`,
    ops,
    label: `Shift ${activity.title} later`,
  };
}

function walkFix(context: FixContext, previous: Activity): Fix | null {
  const chosen = getSelectedOption(previous.leg);
  if (chosen?.mode !== 'walk') return null;
  const other = previous.leg?.options
    .filter((o) => o.mode !== 'walk')
    .sort((a, b) => a.durationMinutes - b.durationMinutes)[0];
  if (!other || other.durationMinutes >= chosen.durationMinutes) return null;
  return {
    kind: 'apply',
    text: `Go by ${other.label.toLowerCase()} instead, ${formatDuration(other.durationMinutes)}`,
    ops: [{ op: 'update_activity', activityId: previous.id, patch: { selectedTransportOptionId: other.id } }],
    label: `Travel to ${context.activity.title} by ${other.label.toLowerCase()}`,
  };
}

/**
 * The proof the Health panel asks for too: nothing is sent out before the day starts, no locked or
 * booked stop moves, no new problem appears elsewhere and the times named come out as said.
 */
function harmless(context: FixContext, fix: Fix | null): Fix | null {
  if (fix?.kind !== 'apply') return fix;
  const { trip, activity, warning, hours, preferences } = context;
  const placeId = activity.place?.id;
  const safe = tryChange(
    {
      trip,
      preferences: preferences ?? {},
      hours: hours && placeId ? { [placeId]: hours } : undefined,
    },
    activity.id,
    warning.code,
    fix.ops,
  );
  if (safe) return { ...fix, ops: safe.ops };
  return warning.code === 'closed' && warning.severity === 'error'
    ? { kind: 'move-day', text: 'Move to another day' }
    : null;
}

function candidate(context: FixContext): Fix | null {
  const { day, activity, warning } = context;
  const index = day.activities.findIndex((a) => a.id === activity.id);
  const spans = daySpans(day.activities);
  const span = spans[index];
  if (!span) return null;
  const previous = day.activities[index - 1];
  const before = spans[index - 1];
  const travel = getSelectedOption(previous?.leg)?.durationMinutes ?? 0;
  /** The first moment the traveler can be at this stop. */
  const earliest = before ? roundUpMinutes(before.end + travel, 5) : 0;

  switch (warning.code) {
    case 'closed':
      return warning.severity === 'error'
        ? closedFix(context, span.start)
        : closingFix(context, span.start, earliest);
    case 'tight_connection':
    case 'overlap':
      return previous ? connectionFix(context, span.start, earliest) : null;
    case 'far_from_previous':
      return previous ? walkFix(context, previous) : null;
    default:
      return null;
  }
}

export const fixFor = (context: FixContext): Fix | null => harmless(context, candidate(context));
