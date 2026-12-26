/** Free text to a draft trip request. Only what the text says survives. */
import type { ParseTripRequest, ParseTripResponse } from '../../../shared/api.ts';
import { diffDays, isValidDate } from '../../../shared/engine/index.ts';
import { AVOID_OPTIONS, DIETARY_OPTIONS, INTEREST_OPTIONS } from '../../../shared/profile.ts';
import type { TravelPreferences } from '../../../shared/schemas.ts';
import { requireLlm } from '../../lib/llm.ts';
import type { AppDeps } from '../../types.ts';
import { LIMITS, type Limits } from './limits.ts';
import { ParsedSchema, type Parsed } from './llmSchemas.ts';
import { askModel } from './model.ts';
import { parsePrompt } from './prompts.ts';
import { cleanName } from './text.ts';

/** Words and shapes that can date a trip, in the languages travelers commonly write. */
const DATE_HINT = new RegExp(
  [
    String.raw`\b(?:today|tonight|tomorrow|weekend|spring|summer|autumn|fall|winter|christmas|xmas|easter|thanksgiving|halloween|new year)\b`,
    String.raw`\b(?:next|this|coming|following)\s+\p{L}+`,
    String.raw`\bin\s+(?:\d+|a|one|two|three|four|few|couple of)\s+(?:days?|weeks?|months?)\b`,
    String.raw`\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december)\b`,
    String.raw`\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b`,
    'enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre',
    'janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre',
    'januar|februar|märz|juni|juli|oktober|dezember|januari|februari|maart|augustus',
    'gennaio|febbraio|aprile|maggio|giugno|luglio|settembre|ottobre|dicembre',
    'janeiro|fevereiro|março|maio|junho|julho|setembro|outubro|dezembro',
    String.raw`\d{1,4}\s*[/.]\s*\d{1,2}|\d{4}-\d{2}-\d{2}|\b\d{1,2}(?:st|nd|rd|th)\b|\d\s*[月日]`,
  ].join('|'),
  'iu',
);

const within = (value: number | null, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) && value >= min
    ? Math.min(max, Math.round(value))
    : undefined;

const NUMBER = /\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?!\d)|\d+(?:[.,'’]\d+)*/g;
const THOUSANDS = /^\s*(?:k|thousand|grand|mille|mila|mil|tausend|duizend|tusen)\b/i;
/** Amounts written in words, or in digits this does not read. */
const IN_WORDS =
  /\b(?:hundred|thousand|cent|cento|cien|cientos|mille|mil|hundert|tausend)\b|[百千万천만]|[^\d\P{Nd}]/iu;

/** The numbers of a text, "1.500" read as 1500 and as 1.5. */
const numbersIn = (text: string) =>
  [...text.matchAll(NUMBER)].flatMap((found) => {
    const times = THOUSANDS.test(text.slice(found.index + found[0].length)) ? 1000 : 1;
    const decimal = found[0].replace(/[.,](\d+)$/, '#$1');
    return [found[0], decimal].map(
      (written) => Number(written.replace(/[^\d#]/g, '').replace('#', '.')) * times,
    );
  });

/** Whether the text says this amount: as it is, per person or per day, or as a range around it. */
function saysAmount(text: string, amount: number, people = 1, days = 1): boolean {
  const said = numbersIn(text).flatMap((n) => [n, n * people, n * days, n * people * days]);
  const below = said.some((n) => n <= amount * 1.01 && n >= amount / 2);
  const above = said.some((n) => n >= amount * 0.99 && n <= amount * 2);
  return (below && above) || IN_WORDS.test(text);
}

const known = (values: readonly string[], options: readonly { id: string }[]) => {
  const ids = new Set<string>(options.map((o) => o.id));
  return [
    ...new Set(
      values.map((v) =>
        v
          .trim()
          .toLowerCase()
          .replace(/[\s-]+/g, '_'),
      ),
    ),
  ].filter((v) => ids.has(v));
};

function startDate(parsed: Parsed, text: string, today: string): string | undefined {
  const date = parsed.startDate?.trim();
  if (!date || !isValidDate(date) || !DATE_HINT.test(text)) return undefined;
  const ahead = diffDays(today, date);
  return ahead >= 0 && ahead <= 1100 ? date : undefined;
}

export function toDraft(parsed: Parsed, text: string, today: string): ParseTripResponse['draft'] {
  const draft: ParseTripResponse['draft'] = {};
  const destination = cleanName(parsed.destination, 200);
  if (destination) draft.destination = destination;

  const start = startDate(parsed, text, today);
  if (start) draft.startDate = start;

  const end = parsed.endDate?.trim();
  const span = start && end && isValidDate(end) ? diffDays(start, end) + 1 : undefined;
  const days = within(parsed.durationDays, 1, 30) ?? within(span ?? null, 1, 30);
  if (days) draft.durationDays = days;

  const travelers = within(parsed.travelers, 1, 50);
  if (travelers) draft.travelers = travelers;

  const budget = parsed.budgetAmount;
  // an amount the text never mentions was made up
  if (
    typeof budget === 'number' &&
    Number.isFinite(budget) &&
    budget > 0 &&
    saysAmount(text, budget, travelers, days)
  ) {
    draft.budgetAmount = Math.round(budget);
    const currency = parsed.currency?.trim().toUpperCase();
    if (currency && /^[A-Z]{3}$/.test(currency)) draft.currency = currency;
  }

  const interests = known(parsed.interests, INTEREST_OPTIONS);
  if (interests.length > 0) draft.interests = interests;

  const preferences: TravelPreferences = {
    ...(parsed.pace ? { pace: parsed.pace } : {}),
    ...(parsed.budgetStyle ? { budgetStyle: parsed.budgetStyle } : {}),
    ...(parsed.companions ? { companions: parsed.companions } : {}),
    ...(parsed.mobility ? { mobility: parsed.mobility } : {}),
  };
  const dietary = known(parsed.dietary, DIETARY_OPTIONS);
  const avoid = known(parsed.avoid, AVOID_OPTIONS);
  if (dietary.length > 0) preferences.dietary = dietary;
  if (avoid.length > 0) preferences.avoid = avoid;
  if (Object.keys(preferences).length > 0) draft.preferences = preferences;

  const mustVisit = parsed.mustVisit.map((name) => cleanName(name)).filter(Boolean);
  if (mustVisit.length > 0) draft.mustVisit = [...new Set(mustVisit)].join(', ').slice(0, 2000);
  const notes = cleanName(parsed.notes, 2000);
  if (notes) draft.notes = notes;
  return draft;
}

const QUESTIONS = [
  ['destination', 'Where would you like to go?'],
  ['startDate', 'When does the trip start?'],
  ['durationDays', 'How many days do you have?'],
  ['travelers', 'How many people are traveling?'],
] as const;

export async function parseTripText(
  deps: AppDeps,
  req: ParseTripRequest,
  signal: AbortSignal,
  limits: Limits = LIMITS,
): Promise<ParseTripResponse> {
  const llm = requireLlm(deps);
  const today = req.today && isValidDate(req.today) ? req.today : deps.now().toISOString().slice(0, 10);
  const { system, prompt } = parsePrompt({ text: req.text, today, profile: req.profile });
  const { object: answer } = await askModel(
    llm,
    { tier: 'fast', purpose: 'planner.parse', schema: ParsedSchema, system, prompt },
    limits.parseMs,
    signal,
  );
  const draft = toDraft(answer, req.text, today);
  const open = QUESTIONS.filter(([field]) => draft[field] === undefined);
  return {
    draft,
    missing: open.map(([field]) => field),
    questions: open.slice(0, 2).map(([, question]) => question),
  };
}
