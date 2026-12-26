/** `check_opening`: is a stop or a looked-up place open on a date. */
import { z } from 'zod';
import { checkOpen, describeHoursForDate, openIntervalsForDate } from '../../../../shared/engine/hours.ts';
import {
  formatDate,
  formatTime,
  isValidDate,
  parseTime,
  tryParseTime,
} from '../../../../shared/engine/time.ts';
import { DateSchema, TimeSchema, type Activity } from '../../../../shared/schemas.ts';
import { oneLine } from '../text.ts';
import { findStop, hoursAreOpenData } from '../trip.ts';
import { defineTool, type ChatTool, type ToolResult, type Turn } from './turn.ts';

const Parameters = z.object({
  activityId: z.string().max(200).optional().describe('A stop of the open trip'),
  placeId: z.string().max(300).optional().describe('A handle returned by lookup_places'),
  date: DateSchema.describe('YYYY-MM-DD'),
  time: TimeSchema.optional().describe('HH:MM; defaults to the planned time of the stop'),
  durationMinutes: z.number().int().min(5).max(1440).optional(),
});
type Args = z.infer<typeof Parameters>;

const SMALL_HOURS_END = 5 * 60;

/**
 * Whether a stop closing its day in the small hours is after midnight: a 00:30 bar listed after
 * dinner starts on the next date, and `HH:MM` alone cannot say so.
 */
function afterMidnight(activities: Activity[], activity: Activity): boolean {
  if (activity.type !== 'nightlife' && activity.type !== 'food') return false;
  const small = (a: Activity) => (tryParseTime(a.time) ?? SMALL_HOURS_END) < SMALL_HOURS_END;
  const index = activities.indexOf(activity);
  return activities.slice(index).every(small) && activities.slice(0, index).some((a) => !small(a));
}

/** A stop matched by another map service has an id that the one in use does not know. */
const placeIdOf = (turn: Turn, { place }: Activity) =>
  place?.provider === turn.deps.places.id ? place.id : undefined;

/** Only places the model was shown, or that the trip already holds, can be asked about. */
function target(turn: Turn, { activityId, placeId }: Args) {
  const stop = activityId ? findStop(turn.req.itinerary, activityId) : undefined;
  if (activityId && !stop) return { error: `There is no stop with id "${oneLine(activityId, 80)}".` };

  if (placeId) {
    const known = turn.handles.get(placeId);
    if (known) return { stop, id: known.id, name: known.label };
    const held = turn.req.itinerary?.days.flatMap((d) => d.activities).find((a) => a.place?.id === placeId);
    if (held) return { stop, id: placeIdOf(turn, held), name: held.title };
    return { error: 'Unknown place. Use lookup_places first and pass the handle it returns.' };
  }
  if (!stop) return { error: 'Pass an activityId from the trip or a handle from lookup_places.' };
  return { stop, id: placeIdOf(turn, stop.activity), name: stop.activity.title };
}

export function checkOpeningTool(turn: Turn): ChatTool {
  const { places } = turn.deps;

  return defineTool({
    name: 'check_opening',
    description: 'Check whether a stop or a looked-up place is open on a date, at a time if given.',
    parameters: Parameters,
    maxCalls: 8,
    lookup: true,
    fallbackLabel: 'Checking opening hours',
    label: (args) => {
      const found = target(turn, args);
      return 'name' in found && found.name
        ? `Checking opening hours for ${oneLine(found.name, 60)}`
        : 'Checking opening hours';
    },
    run: async (args, { signal }) => {
      const found = target(turn, args);
      if ('error' in found) return { error: found.error };
      const { date } = args;
      if (!isValidDate(date)) return { error: `"${date}" is not a real date.` };

      const base = {
        place: oneLine(found.name, 80),
        date,
        weekday: formatDate(date, 'en-US', { weekday: 'long' }),
      };
      const unknown = (reason: string): ToolResult => ({ ...base, open: 'unknown', reason });
      if (!found.id) {
        return {
          ...base,
          open: 'unknown',
          error:
            'This stop is not matched to a real place. Look it up with lookup_places and pass the handle as placeId.',
        };
      }

      const details = await places.getDetails(found.id, {
        level: 'planning',
        nameHint: found.name,
        forDate: date,
        signal,
      });
      if (!details) return unknown('No details are available for this place.');
      if (details.businessStatus && details.businessStatus !== 'operational') {
        return { ...base, open: false, note: `It is ${details.businessStatus.replace('_', ' ')}.` };
      }
      const hours = details.openingHours;
      if (!hours) return unknown('Opening hours are not known.');

      const openData = hoursAreOpenData(places);
      // Google's own hours text stays out of the model; open-data hours may be quoted
      const hoursText = openData
        ? { hoursForDay: describeHoursForDate(hours, date), source: 'open data' }
        : {};
      const scheduled = found.stop?.day.date === date ? found.stop.activity : undefined;
      const time = args.time ?? scheduled?.time;
      if (!time) {
        return { ...base, open: openIntervalsForDate(hours, date).length > 0, ...hoursText };
      }

      const duration = args.durationMinutes ?? found.stop?.activity.durationMinutes ?? 60;
      const nextDay =
        scheduled && time === scheduled.time && afterMidnight(found.stop?.day.activities ?? [], scheduled);
      const check = checkOpen(hours, date, parseTime(time) + (nextDay ? 1440 : 0), duration);
      if (check.status === 'unknown') return unknown('Opening hours are not known.');
      const open = check.status !== 'closed';
      return {
        ...base,
        time,
        ...(nextDay ? { afterMidnight: true } : {}),
        open,
        ...(check.status === 'partial' ? { fitsVisit: false, note: 'It closes before the visit ends.' } : {}),
        ...(openData && check.status === 'closed' && check.opensAtMin !== undefined
          ? { opensAt: formatTime(check.opensAtMin % 1440) }
          : {}),
        ...(openData && check.status === 'partial' && check.closesAtMin !== undefined
          ? { closesAt: formatTime(check.closesAtMin % 1440) }
          : {}),
        ...hoursText,
      };
    },
    summarize: (result) => {
      if (result.open === true) return result.fitsVisit === false ? 'Closes during the visit' : 'Open';
      if (result.open === false) return 'Closed';
      return result.open === 'unknown' ? 'Hours not known' : undefined;
    },
  });
}
