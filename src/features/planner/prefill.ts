/** Fills the planner from the landing page: a described trip, or a chosen destination idea. */

import type { ParseTripResponse } from '../../../shared/api.ts';
import type { DestinationIdea } from '../../../shared/schemas.ts';
import { useGenerationStore } from '../../lib/stores/generation.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { isMonth, monthOf } from './dates.ts';
import { loadDraft, saveDraft, storableDraft } from './draft.ts';
import {
  chooseTravelers,
  emptyDraft,
  INTAKE_FIELDS,
  isBlank,
  withOverride,
  type IntakeField,
  type PlannerDraft,
} from './model.ts';

/** Replaces the draft, keeping the old one at hand if it held anything. */
function replaceDraft(
  next: PlannerDraft,
  intake: Omit<NonNullable<PlannerDraft['intake']>, 'replaced'>,
): void {
  // a plan that came to nothing was about the details that are replaced here
  const { generation, dismiss } = useGenerationStore.getState();
  if (generation?.status === 'failed' || generation?.status === 'cancelled') dismiss();
  const previous = loadDraft();
  saveDraft({
    ...next,
    revision: previous.revision + 1,
    intake: {
      ...intake,
      ...(isBlank(previous) ? {} : { replaced: storableDraft({ ...previous, intake: undefined }) }),
    },
  });
}

const MONTHS = '(?:january|february|march|april|may|june|july|august|september|october|november|december)';
/** A number that counts something else: "in May 5 days". */
const NOT_A_COUNT = '(?!\\s*-?\\s*(?:days?|nights?|weeks?|people|adults|kids|travell?ers))';

/** Words that name a day, not just a part of the year. */
const DAY = new RegExp(
  [
    '\\d{4}-\\d{2}-\\d{2}',
    '\\d{1,2}[/.]\\d{1,2}',
    '\\b\\d{1,2}(?:st|nd|rd|th)\\b',
    '\\b(?:today|tonight|tomorrow|weekend|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\\b',
    '\\b(?:next week|in \\w+ (?:days?|weeks?))\\b',
    `\\b\\d{1,2}\\s+(?:of\\s+)?${MONTHS}\\b`,
    `\\b${MONTHS}\\.?\\s+\\d{1,2}\\b${NOT_A_COUNT}`,
  ].join('|'),
  'i',
);
const LOOSE = new RegExp(
  `\\b(?:in|during|around|this|next|early|late|mid)[\\s-]+(?:${MONTHS}|spring|summer|autumn|fall|winter)\\b`,
  'i',
);

/** "In May": the parser has to pick a day for it, the form should not pretend that one was said. */
export const namesOnlyAMonth = (text: string): boolean => LOOSE.test(text) && !DAY.test(text);

const union = (a: readonly string[] | undefined, b: readonly string[]): string[] => [
  ...new Set([...(a ?? []), ...b]),
];

export function startFromDescription({ draft, missing, questions }: ParseTripResponse, text: string): void {
  const profile = useProfileStore.getState().profile;
  const next = emptyDraft();
  if (draft.destination) next.destination = { name: draft.destination };
  if (draft.startDate) {
    if (namesOnlyAMonth(text)) {
      next.dateMode = 'month';
      next.month = monthOf(draft.startDate);
    } else next.startDate = draft.startDate;
  }
  if (draft.durationDays) next.days = Math.min(30, Math.max(1, Math.round(draft.durationDays)));
  if (draft.travelers) next.travelers = Math.min(50, Math.max(1, Math.round(draft.travelers)));
  if (draft.budgetAmount) next.budget = String(draft.budgetAmount);
  if (draft.currency) next.currency = draft.currency;
  if (draft.mustVisit) next.mustSee = draft.mustVisit;
  if (draft.notes) next.notes = draft.notes;

  const said = draft.preferences ?? {};
  if (draft.interests?.length) {
    next.overrides = withOverride(next, profile, 'interests', union(profile.interests, draft.interests));
  }
  for (const field of ['pace', 'budgetStyle', 'companions', 'mobility'] as const) {
    if (said[field] !== undefined) next.overrides = withOverride(next, profile, field, said[field]);
  }
  if (next.travelers !== undefined) Object.assign(next, chooseTravelers(next, next.travelers));
  // Something said once never removes what the profile already asks for: an allergy stays.
  for (const field of ['dietary', 'avoid'] as const) {
    if (!said[field]?.length) continue;
    next.overrides = withOverride(next, profile, field, union(profile.preferences[field], said[field]));
  }

  const open = missing
    .slice(0, questions.length)
    .flatMap((field, i) =>
      (INTAKE_FIELDS as readonly string[]).includes(field)
        ? [{ field: field as IntakeField, question: questions[i]! }]
        : [],
    );
  replaceDraft(next, { source: 'describe', open });
}

export interface IdeaChoice {
  days: number;
  /** `YYYY-MM`, or "" for no particular month. */
  month: string;
  /** The traveler's own budget, as typed. */
  budget: string;
  currency: string;
  /** What they said they were after. */
  wanted: string;
}

export function startFromIdea(idea: DestinationIdea, choice: IdeaChoice): void {
  const next = emptyDraft();
  const { destination, country, location } = idea;
  const name =
    country && !destination.toLowerCase().includes(country.toLowerCase())
      ? `${destination}, ${country}`
      : destination;
  next.destination = { name, ...(location ? { location } : {}) };
  next.days = choice.days;
  if (isMonth(choice.month)) {
    next.dateMode = 'month';
    next.month = choice.month;
  }
  if (choice.budget.trim()) {
    next.budget = choice.budget.trim();
    next.currency = choice.currency;
  }
  if (choice.wanted.trim()) next.notes = `Looking for: ${choice.wanted.trim()}`;
  replaceDraft(next, { source: 'idea', open: [] });
}
