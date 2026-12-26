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
  type Intake,
  type IntakeField,
  type PlannerDraft,
} from './model.ts';

/** Replaces the draft, keeping the old one at hand if it held anything. */
function replaceDraft(next: PlannerDraft, intake: Pick<Intake, 'source' | 'open'>): void {
  // a plan that came to nothing was about the details that are replaced here
  const { generation, dismiss } = useGenerationStore.getState();
  if (generation?.status === 'failed' || generation?.status === 'cancelled') dismiss();
  const { intake: before, ...previous } = loadDraft();
  const revision = previous.revision + 1;
  // Trying again with other words: what was typed by hand before the first try is what counts.
  const replaced =
    before?.replaced !== undefined && before.revision === previous.revision
      ? before.replaced
      : isBlank(previous)
        ? undefined
        : storableDraft(previous);
  saveDraft({ ...next, revision, intake: { ...intake, revision, replaced } });
}

const { raw } = String;
const MONTHS =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DAY_NUMBER = '(?:0?[1-9]|[12]\\d|3[01])';
/** A number that counts something else: "in May 5 days", "in May 1,500 euros". */
const NOT_A_COUNT = raw`(?![.,]?\d|(?:\s*(?:-|–|to|or)\s*\d{1,2})?[\s-]*(?:[€$£]|(?:days?|nights?|weeks?|people|persons?|adults?|kids?|child(?:ren)?|friends?|couples?|families|of us|travell?ers?|stars?|euros?|dollars?|pounds?|eur|usd|gbp)\b))`;

/** Words that name a day, not just a part of the year. */
const DAY = new RegExp(
  [
    raw`\b\d{4}-\d{2}-\d{2}\b`,
    // "10/05", but not "24/7"; "3.5." and "12.07.2027", but not "12.50" or "1.200"
    raw`(?<![\d.,/])(?!24/7\b)${DAY_NUMBER}/${DAY_NUMBER}(?!\d)`,
    raw`(?<![\d.,/])${DAY_NUMBER}\.\s?${DAY_NUMBER}\.(?!\d{3}\b)`,
    // "the 3rd", but not "our 10th anniversary"
    raw`\b${DAY_NUMBER}(?:st|nd|rd|th)\b(?!\s+(?:birthday|anniversary|century|time|visit|trip|arrondissement|district|floor))`,
    raw`\b(?:today|tonight|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b`,
    // "next weekend", but not "a long weekend"
    raw`(?<!\b(?:an?|long)\s+)\bweekend\b`,
    raw`\b(?:next week|in \w+ (?:days?|weeks?))\b`,
    raw`\b${DAY_NUMBER}\s+(?:of\s+)?${MONTHS}\b`,
    raw`\b${MONTHS}\.?\s+${DAY_NUMBER}\b${NOT_A_COUNT}`,
  ].join('|'),
  'i',
);
/** "Late May" is not among these: the day the parser picked for it says more than the month does. */
const LOOSE = new RegExp(
  raw`\b(?:in|during|around|this|next)\s+(?:${MONTHS}|spring|summer|autumn|fall|winter)\b`,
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
  /** Only if it was their choice: the profile decides otherwise. */
  currency?: string | undefined;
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
  next.budget = choice.budget.trim();
  next.currency = choice.currency;
  if (choice.wanted.trim()) next.notes = `Looking for: ${choice.wanted.trim()}`;
  replaceDraft(next, { source: 'idea', open: [] });
}
