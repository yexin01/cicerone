/** `weather`: daily weather where the trip is, for a date or the trip's dates. */
import { z } from 'zod';
import { addDays, formatDate, isValidDate } from '../../../../shared/engine/time.ts';
import { haversineMeters } from '../../../../shared/engine/geo.ts';
import { DateSchema, type LatLng } from '../../../../shared/schemas.ts';
import { mapLimit } from '../../../lib/concurrency.ts';
import { attempt } from '../../planner/async.ts';
import { isImperial, today } from '../prompt.ts';
import { oneLine } from '../text.ts';
import { defineTool, type ChatTool, type Turn } from './turn.ts';
import { placeInView, placeOfDay } from './where.ts';

const Parameters = z.object({
  date: DateSchema.optional().describe('YYYY-MM-DD; omit for the trip dates'),
});

const MAX_DAYS = 14;
/** Two places this close share their weather. */
const SAME_AREA_METERS = 15_000;
/** Less than the whole call may take, so that one slow answer does not cost the others. */
const FORECAST_MS = 10_000;

function range(turn: Turn, date: string | undefined): { start: string; end: string } {
  if (date) return { start: date, end: date };
  const now = today(turn.deps, turn.req);
  const dates = (turn.req.itinerary?.days ?? [])
    .map((d) => d.date)
    .filter(isValidDate)
    .toSorted();
  const first = dates[0];
  const last = dates.at(-1);
  if (!first || !last) return { start: now, end: addDays(now, 4) };
  // during the trip, the days already behind the traveler are of no use
  const start = now > first && now <= last ? now : first;
  const cap = addDays(start, MAX_DAYS - 1);
  return { start, end: last < cap ? last : cap };
}

/** Days in a row that are spent in one area. */
interface Stretch {
  location: LatLng;
  start: string;
  end: string;
  city?: string;
}

/** Where to ask about which dates: a trip through several cities has the weather of each. */
async function stretches(turn: Turn, date: string | undefined, signal: AbortSignal): Promise<Stretch[]> {
  const { start, end } = range(turn, date);
  const days = (turn.req.itinerary?.days ?? [])
    .filter((d) => isValidDate(d.date) && d.date >= start && d.date <= end)
    .toSorted((a, b) => a.date.localeCompare(b.date));
  if (days.length === 0) {
    const location = await placeInView(turn, signal);
    return location ? [{ location, start, end }] : [];
  }
  const locations = await mapLimit(days, 5, (day) => placeOfDay(turn, day, signal), signal);
  const found: Stretch[] = [];
  days.forEach(({ date: on, city }, i) => {
    const location = locations[i];
    if (!location) return;
    const last = found.at(-1);
    if (last && haversineMeters(last.location, location) <= SAME_AREA_METERS) last.end = on;
    else found.push({ location, start: on, end: on, city });
  });
  return found;
}

const readable = (condition: string) => condition.replaceAll('_', ' ');

/** One day of the answer, in the traveler's degrees. */
export interface DayWeather {
  date: string;
  city?: string;
  kind: string;
  condition: string;
  tempMax: number;
  tempMin: number;
  rainChancePercent?: number;
}

export function weatherTool(turn: Turn): ChatTool {
  const imperial = isImperial(turn.req);
  const degrees = (celsius: number) => Math.round(imperial ? celsius * 1.8 + 32 : celsius);
  const unit = imperial ? '°F' : '°C';

  return defineTool({
    name: 'weather',
    description:
      'Daily weather where each day of the trip is spent. Far-off dates return typical conditions.',
    parameters: Parameters,
    maxCalls: 3,
    timeoutMs: 25_000,
    fallbackLabel: 'Checking the weather',
    label: ({ date }) =>
      date && isValidDate(date)
        ? `Checking the weather for ${formatDate(date, 'en-US', { weekday: 'short', day: 'numeric', month: 'short' })}`
        : 'Checking the weather',
    run: async ({ date }, { signal }) => {
      if (date && !isValidDate(date)) return { error: `"${date}" is not a real date.` };
      const places = await stretches(turn, date, signal);
      if (places.length === 0) return { error: 'The place to check is not known.' };

      const answers = await mapLimit(
        places,
        4,
        ({ location, start, end }) =>
          attempt(
            (s) => turn.deps.weather.getDaily({ location, start, end, signal: s }),
            FORECAST_MS,
            signal,
          ),
        signal,
      );
      const forecast = answers.flatMap((answer, i) =>
        answer.ok ? answer.value.map((day) => ({ ...day, city: places[i]?.city })) : [],
      );
      const failure = answers.find((answer) => !answer.ok);
      if (forecast.length === 0 && failure) throw failure.error;
      if (forecast.length === 0) return { error: 'No weather data for these dates.' };
      turn.flags.weather = true;
      return {
        ...(turn.deps.env.mock ? {} : { credit: turn.deps.weather.attribution() }),
        unit,
        days: forecast.slice(0, MAX_DAYS).map((d): DayWeather => ({
          date: d.date,
          ...(places.length > 1 && d.city ? { city: oneLine(d.city, 60) } : {}),
          kind: d.kind,
          condition: d.condition,
          tempMax: degrees(d.tempMaxC),
          tempMin: degrees(d.tempMinC),
          ...(d.precipProbability === undefined ? {} : { rainChancePercent: d.precipProbability }),
        })),
        ...(forecast.some((d) => d.kind === 'climate')
          ? { note: 'Entries of kind "climate" are typical conditions, not a forecast. Say so.' }
          : {}),
        ...(failure ? { incomplete: 'The weather of some days could not be read.' } : {}),
      };
    },
    summarize: (result) => {
      if (!Array.isArray(result.days)) return undefined;
      const days = result.days as DayWeather[];
      const [only] = days;
      if (!only) return undefined;
      const typical = days.every((d) => d.kind === 'climate') ? 'Typically ' : '';
      // the line shows the provider's numbers, so it says whose they are
      const credit = typeof result.credit === 'string' ? ` · ${result.credit}` : '';
      if (days.length === 1) return `${typical}${readable(only.condition)}, ${only.tempMax}${unit}${credit}`;
      const low = Math.min(...days.map((d) => d.tempMax));
      const high = Math.max(...days.map((d) => d.tempMax));
      const highs = low === high ? high : `${low} to ${high}`;
      return `${typical}highs of ${highs}${unit} over ${days.length} days${credit}`;
    },
  });
}
