/** The model's two passes: an outline of the whole trip, then each day in detail. */
import { formatTime } from '../../../shared/engine/index.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { AppError, throwIfAborted } from '../../lib/errors.ts';
import { clip } from '../../lib/prompt.ts';
import type { LlmProvider } from '../../types.ts';
import { stageClock, type Within } from './async.ts';
import { travelDayWindow, type TripRequest } from './context.ts';
import { CAPS, type Limits } from './limits.ts';
import { DayDraftSchema, OutlineSchema, type DayDraft, type Outline } from './llmSchemas.ts';
import { askModel, modelUnavailable } from './model.ts';
import { dayPrompt, outlinePrompt, type DayFacts } from './prompts.ts';
import { researchNotes, type Research } from './research.ts';
import { toProposal, type Proposal } from './stops.ts';
import { cleanName, cleanProse, nameKey, samePlaceName } from './text.ts';

export interface DraftDay {
  dayNumber: number;
  date: string;
  title: string;
  summary: string;
  city: string;
  stops: Proposal[];
}

export interface TripOutline {
  title: string;
  summary: string;
  proposedBudget?: number;
  days: DraftDay[];
}

export interface DraftContext {
  llm: LlmProvider;
  request: TripRequest;
  research: Research;
  currency: string;
  dates: string[];
  limits: Limits;
  within: Within;
  signal: AbortSignal;
}

/** More than the pace allows, so that unconfirmed or closed places can go and leave a full day. */
const spareStops = (request: TripRequest) => request.pace.maxActivitiesPerDay + 3;

const NO_FREE_TIME = 'no free time';

export function dayFacts(ctx: DraftContext, dayNumber: number): DayFacts {
  const { request, research, dates } = ctx;
  const date = dates[dayNumber - 1] as string;
  const window = travelDayWindow(
    request.window,
    request.input.logistics,
    dayNumber,
    dates.map((_, i) => i + 1),
  );
  const weather = research.weather.get(date);
  const rain = weather?.precipProbability;
  const holidays = research.holidays.filter((h) => h.date === date).map((h) => clip(h.name, 80));
  return {
    dayNumber,
    date,
    freeTime:
      window.end - window.start >= 60
        ? `${formatTime(window.start)}-${formatTime(window.end % 1440)}`
        : NO_FREE_TIME,
    maxStops: request.pace.maxActivitiesPerDay,
    weather: weather
      ? `${weather.kind === 'climate' ? 'typically ' : ''}${weather.condition.replace('_', ' ')}, ${Math.round(weather.tempMaxC)} C${rain === undefined ? '' : `, rain ${Math.round(rain)}%`}`
      : undefined,
    holiday: holidays.join(', ') || undefined,
  };
}

/** Reads the model's days in order, however it numbered them, and drops repeats. */
export function normaliseOutline(outline: Outline, request: TripRequest, dates: string[]): TripOutline {
  const numbers = outline.days.map((d) => d.dayNumber);
  const numbered =
    numbers.every((n) => Number.isInteger(n) && n >= 1) && new Set(numbers).size === numbers.length;
  const seen = new Set<string>();

  const days = dates.map((date, i): DraftDay => {
    const source = numbered ? outline.days.find((d) => d.dayNumber === i + 1) : outline.days[i];
    const city = cleanName(source?.city, 80) || request.destination;
    const stops: Proposal[] = [];
    for (const stop of source?.stops ?? []) {
      const proposal = toProposal(stop, city);
      const key = proposal && nameKey(proposal.name);
      if (!proposal || !key || seen.has(key) || stops.length >= spareStops(request)) continue;
      seen.add(key);
      stops.push(proposal);
    }
    const theme = cleanName(source?.theme, 100);
    return { dayNumber: i + 1, date, title: theme || `Day ${i + 1} in ${city}`, summary: '', city, stops };
  });

  const budget = outline.proposedBudget;
  return {
    title:
      cleanName(outline.title, 100) ||
      `${dates.length} ${dates.length === 1 ? 'day' : 'days'} in ${request.destination}`,
    summary: cleanProse(outline.summary, 500),
    proposedBudget: typeof budget === 'number' && Number.isFinite(budget) && budget > 0 ? budget : undefined,
    days,
  };
}

/** A late landing and an early flight home can leave a trip with no time in it at all. */
export const hasFreeTime = (ctx: DraftContext) =>
  ctx.dates.some((_, i) => dayFacts(ctx, i + 1).freeTime !== NO_FREE_TIME);

export async function draftOutline(ctx: DraftContext): Promise<TripOutline> {
  const { llm, request, currency, dates, limits, within, signal } = ctx;
  const { system, prompt } = outlinePrompt({
    request,
    currency,
    days: dates.map((_, i) => dayFacts(ctx, i + 1)),
    research: researchNotes(ctx.research),
  });
  const answer = await askModel(
    llm,
    { tier: 'smart', purpose: 'planner.outline', schema: OutlineSchema, system, prompt },
    within(limits.outlineMs, limits.afterDraftMs),
    signal,
  );
  const outline = normaliseOutline(answer, request, dates);
  if (outline.days.every((day) => day.stops.length === 0) && hasFreeTime(ctx)) {
    throw new AppError('invalid_model_output', 'The planner could not draft this trip. Please try again.');
  }
  return outline;
}

/** The detailed stops keep what the outline said about them when the second pass left it out. */
function mergeDay(planned: Proposal[], detailed: Proposal[]): Proposal[] {
  return detailed.map((stop) => {
    const before = planned.find((p) => samePlaceName(p.name, stop.name));
    if (!before) return stop;
    return {
      ...stop,
      why: stop.why || before.why,
      cost: stop.cost || (before.cost ?? stop.cost),
      mustBook: stop.mustBook || before.mustBook,
    };
  });
}

/**
 * Expands each day. A day whose call fails keeps its outline, which is already a usable plan.
 */
export async function draftDays(
  ctx: DraftContext,
  outline: TripOutline,
  onDay: (day: DraftDay, detailed: boolean) => Promise<void>,
): Promise<DraftDay[]> {
  const { llm, request, currency, limits, within, signal } = ctx;
  const clock = stageClock(within(limits.draftStageMs, limits.afterDraftMs));
  const listed = (days: DraftDay[]) => days.flatMap((d) => d.stops.map((s) => s.name));
  let unavailable = false;
  // nothing fits on a day without time: a must-see the outline put there goes to another day
  const isFree = (day: DraftDay) => dayFacts(ctx, day.dayNumber).freeTime !== NO_FREE_TIME;
  const outlined = outline.days.map((day) => (isFree(day) ? day : { ...day, stops: [] }));

  return mapLimit(
    outlined,
    CAPS.draftConcurrency,
    async (day) => {
      if (!isFree(day)) return day;
      const facts = dayFacts(ctx, day.dayNumber);
      const elsewhere = listed(outlined.filter((d) => d !== day));
      const { system, prompt } = dayPrompt({
        request,
        currency,
        day: {
          ...facts,
          theme: day.title,
          city: day.city,
          stops: day.stops.map((s) => ({
            name: s.name,
            type: s.type,
            durationMinutes: s.durationMinutes,
            indoor: s.indoor,
            mustBook: s.mustBook,
            why: s.why,
            estimatedCost: s.cost,
          })),
        },
        elsewhere,
      });
      let answer: DayDraft | undefined;
      const ms = clock.left(limits.dayMs);
      if (!unavailable && ms >= limits.leastModelMs) {
        try {
          answer = await askModel(
            llm,
            {
              tier: 'smart',
              thinking: 'low',
              purpose: 'planner.day',
              schema: DayDraftSchema,
              system,
              prompt,
            },
            ms,
            signal,
          );
        } catch (err) {
          throwIfAborted(signal);
          // a quota or key problem will not go away for the next day
          unavailable ||= modelUnavailable(err);
        }
      }

      let detailed: Proposal[] = [];
      let title = day.title;
      let summary = day.summary;
      if (answer) {
        detailed = answer.stops
          .flatMap((stop) => toProposal(stop, day.city) ?? [])
          .slice(0, spareStops(request));
        title = cleanName(answer.title, 100) || title;
        summary = cleanProse(answer.summary, 300);
      }
      const next = {
        ...day,
        title,
        summary,
        stops: detailed.length > 0 ? mergeDay(day.stops, detailed) : day.stops,
      };
      await onDay(next, detailed.length > 0);
      return next;
    },
    signal,
  );
}
