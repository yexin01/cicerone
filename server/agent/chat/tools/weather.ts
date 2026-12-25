/** `weather`: daily weather where the trip is, for a date or the trip's dates. */
import { z } from 'zod';
import { addDays, formatDate, isValidDate } from '../../../../shared/engine/time.ts';
import { DateSchema, type DailyWeather } from '../../../../shared/schemas.ts';
import { today } from '../prompt.ts';
import { dayCenter, tripCenter } from '../trip.ts';
import { defineTool, type ChatTool, type Turn } from './turn.ts';

const Parameters = z.object({
  date: DateSchema.optional().describe('YYYY-MM-DD; omit for the trip dates'),
});

const MAX_DAYS = 14;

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

const readable = (condition: string) => condition.replaceAll('_', ' ');

export function weatherTool(turn: Turn): ChatTool {
  return defineTool({
    name: 'weather',
    description: 'Daily weather for where the trip is. Far-off dates return typical conditions.',
    parameters: Parameters,
    maxCalls: 3,
    fallbackLabel: 'Checking the weather',
    label: ({ date }) =>
      date && isValidDate(date)
        ? `Checking the weather for ${formatDate(date, 'en-US', { weekday: 'short', day: 'numeric', month: 'short' })}`
        : 'Checking the weather',
    run: async ({ date }, { signal }) => {
      const { itinerary, context } = turn.req;
      if (date && !isValidDate(date)) return { error: `"${date}" is not a real date.` };
      const day = itinerary?.days.find((d) =>
        date ? d.date === date : d.dayNumber === context?.selectedDayNumber,
      );
      const location = dayCenter(day) ?? tripCenter(itinerary) ?? context?.userLocation;
      if (!location) return { error: 'The place to check is not known.' };

      const forecast = await turn.deps.weather.getDaily({ location, ...range(turn, date), signal });
      if (forecast.length === 0) return { error: 'No weather data for these dates.' };
      turn.flags.weather = true;
      return {
        ...(turn.deps.env.mock ? {} : { credit: turn.deps.weather.attribution() }),
        days: forecast.slice(0, MAX_DAYS).map((d) => ({
          date: d.date,
          kind: d.kind,
          condition: d.condition,
          tempMaxC: Math.round(d.tempMaxC),
          tempMinC: Math.round(d.tempMinC),
          ...(d.precipProbability === undefined ? {} : { rainChancePercent: d.precipProbability }),
        })),
        ...(forecast.some((d) => d.kind === 'climate')
          ? { note: 'Entries of kind "climate" are typical conditions, not a forecast. Say so.' }
          : {}),
      };
    },
    summarize: (result) => {
      if (!Array.isArray(result.days)) return undefined;
      const days = result.days as (Pick<DailyWeather, 'condition' | 'tempMaxC' | 'tempMinC'> & {
        kind: string;
      })[];
      const [only] = days;
      if (!only) return undefined;
      const typical = days.every((d) => d.kind === 'climate') ? 'Typically ' : '';
      // the line shows the provider's numbers, so it says whose they are
      const credit = typeof result.credit === 'string' ? ` · ${result.credit}` : '';
      if (days.length === 1) return `${typical}${readable(only.condition)}, ${only.tempMaxC}°C${credit}`;
      const low = Math.min(...days.map((d) => d.tempMaxC));
      const high = Math.max(...days.map((d) => d.tempMaxC));
      return `${typical}highs of ${low} to ${high}°C over ${days.length} days${credit}`;
    },
  });
}
