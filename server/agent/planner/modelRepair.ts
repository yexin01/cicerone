/**
 * The one repair call: what code could not fix is put to the model as plain derived statements, and
 * its edits are checked and applied like any other. They are kept only if the plan gets better.
 */
import { computeBudget } from '../../../shared/engine/index.ts';
import { formatMoney } from '../../../shared/format.ts';
import type { TravelerProfile } from '../../../shared/profile.ts';
import type { DayPlan, Itinerary, TravelPreferences } from '../../../shared/schemas.ts';
import { throwIfAborted } from '../../lib/errors.ts';
import type { LlmProvider } from '../../types.ts';
import { issuesOf, type Rules } from './board.ts';
import { applyEdits, type AppliedEdits, type VerifyStop } from './edits.ts';
import { EditsSchema, type Edit } from './llmSchemas.ts';
import { askModel } from './model.ts';
import { repairPrompt, weekdayName } from './prompts.ts';
import { renderTrip } from './render.ts';
import { closedAllDay } from './schedule.ts';

export interface Problem {
  activityId: string | null;
  dayNumber: number | null;
  kind: string;
  /** Built by code from ids, days and times: nothing a provider or a page wrote. */
  statement: string;
}

/** Days with room for a visit on which nothing survived, for instance because no stop was real. */
export function emptyDays(itinerary: Itinerary, rules: Rules): DayPlan[] {
  return itinerary.days.filter((day) => {
    const { start, end } = rules.windowFor(day);
    return day.activities.length === 0 && end - start >= ROOM_FOR_A_VISIT;
  });
}

const ROOM_FOR_A_VISIT = 4 * 60;

export function findProblems(itinerary: Itinerary, rules: Rules, givenBudget: boolean): Problem[] {
  const problems: Problem[] = [];
  for (const day of itinerary.days) {
    const weekday = weekdayName(day.date);
    for (const issue of issuesOf(day, rules)) {
      const activity = day.activities.find((a) => a.id === issue.id);
      if (!activity) continue;
      const hours = rules.hours(activity);
      const at = `Stop ${activity.id} (day ${day.dayNumber}, ${weekday})`;
      const statement = {
        closed:
          hours && closedAllDay(hours, day.date)
            ? `${at} is closed all day on ${weekday}.`
            : `${at} is closed at ${activity.time}.`,
        partial: `${at} closes before a visit starting at ${activity.time} would end.`,
        late: `${at} does not fit before the day ends.`,
        early: `${at} starts before the traveler is free.`,
        mealtime: `${at} is a meal that fell at ${activity.time}.`,
        overlap: `${at} overlaps a fixed time.`,
      }[issue.kind];
      problems.push({ activityId: activity.id, dayNumber: day.dayNumber, kind: issue.kind, statement });
    }
  }
  for (const day of emptyDays(itinerary, rules)) {
    problems.push({
      activityId: null,
      dayNumber: day.dayNumber,
      kind: 'empty',
      statement: `Day ${day.dayNumber} (${weekdayName(day.date)}) has nothing planned. Add up to two stops.`,
    });
  }
  const budget = computeBudget(itinerary);
  if (givenBudget && budget.overBudget) {
    problems.push({
      activityId: null,
      dayNumber: null,
      kind: 'over_budget',
      statement: `The plan costs about ${formatMoney(budget.total, budget.currency)}, over the budget of ${formatMoney(itinerary.totalBudget, budget.currency)}.`,
    });
  }
  return problems.slice(0, 20);
}

export interface RepairCall {
  llm: LlmProvider;
  profile?: TravelerProfile;
  preferences: TravelPreferences;
  rules: Rules;
  verify: VerifyStop;
  ms: number;
  signal: AbortSignal;
  nowIso: string;
}

/** `null` when the call failed or changed nothing. */
export async function repairWithModel(
  itinerary: Itinerary,
  problems: Problem[],
  call: RepairCall,
): Promise<AppliedEdits | null> {
  const { llm, rules, signal } = call;
  const { system, prompt } = repairPrompt({
    trip: renderTrip(itinerary, rules.keep),
    problems,
    profile: call.profile,
    preferences: call.preferences,
  });
  let edits: Edit[];
  try {
    const { object } = await askModel(
      llm,
      { tier: 'smart', thinking: 'low', purpose: 'planner.repair', schema: EditsSchema, system, prompt },
      call.ms,
      signal,
    );
    // nobody asked for an hour here
    edits = object.edits.map((edit) => ({ ...edit, hourAsked: false }));
  } catch {
    // the plan stands as code left it, with its warnings
    throwIfAborted(signal);
    return null;
  }
  const applied = await applyEdits(itinerary, edits, {
    guards: {
      named: new Set(),
      keep: rules.keep,
      frozen: rules.frozen,
      preferences: call.preferences,
    },
    verify: call.verify,
    signal,
    nowIso: call.nowIso,
  });
  return applied.changedDays.size > 0 ? applied : null;
}
