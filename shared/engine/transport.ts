/** Choosing between the travel options of a leg, and reading the transport strings v1 stored. */

import type { Activity, TransportOption, TravelLeg, TravelPreferences } from '../schemas.ts';
import { parseLocalizedNumber } from '../currency.ts';

export type TransportKind = TransportOption['mode'];

/** Longest walk suggested by default when the traveler has not said otherwise. */
export const DEFAULT_MAX_WALK_MINUTES = 20;

/* ------------------------------------------------------------------ */
/* Legacy strings                                                      */
/* ------------------------------------------------------------------ */

/** Order matters: "cable car" is transit and "water taxi" is a taxi before "car" and "boat" apply. */
const MODE_PATTERNS: ReadonlyArray<readonly [TransportKind, RegExp]> = [
  ['walk', /\b(walk(ing)?|foot|stroll)\b/i],
  ['taxi', /\b(taxi|cab|uber|lyft|bolt|grab|ride ?share|tuk[- ]?tuk|rickshaw|private transfer)\b/i],
  [
    'transit',
    /\b(metro|subway|underground|tube|bus|tram|train|rail(way)?|ferry|boat|vaporetto|funicular|cable car|transit|public transport|shuttle|monorail|streetcar|trolley|mrt|bts|rer|[su][- ]?bahn)\b/i,
  ],
  ['bicycle', /\b(bike|bicycle|cycl(e|ing)|e-?bike)\b/i],
  ['drive', /\b(drive|driving|car|rental|self[- ]drive)\b/i],
];

/** Classifies a free-text mode name such as "Uber", "Metro A" or "On foot". */
export function classifyTransportMode(name: string): TransportKind {
  return MODE_PATTERNS.find(([, pattern]) => pattern.test(name))?.[0] ?? 'other';
}

const NUMBER = String.raw`\d+(?:[.,]\d+)?`;
const RANGE = String.raw`(?:(${NUMBER})\s*(?:-|–|—|to)\s*)?(${NUMBER})`;
const HOURS = new RegExp(String.raw`${RANGE}\s*(?:hours?|hrs?|h)(?![a-z])`, 'i');
const MINUTES = new RegExp(String.raw`${RANGE}\s*(minutes?|mins?|min|m|')(?![a-z])`, 'i');
const TRAILING_MINUTES = new RegExp(String.raw`^\s*(\d{1,2})(?![\d.,a-z])`, 'i');

/*
 * Real transport strings are tens of characters. The input can be model output, and the patterns
 * here backtrack quadratically, so it is bounded and its blank runs collapsed first.
 */
const MAX_LEG_CHARS = 600;
const MAX_DURATION_CHARS = 120;
const tidy = (text: string, max: number) => text.slice(0, max).replace(/[^\S\n]+/g, ' ');

const decimal = (text: string) => Number(text.replace(',', '.'));

/** Minutes from "1h 10m", "15 min", "approx. 20-25 mins". Ranges keep the longer value. */
export function parseDurationText(input: string): number | null {
  const text = tidy(input, MAX_DURATION_CHARS);
  let total: number | null = null;
  let rest = text;
  const hours = HOURS.exec(text);
  if (hours) {
    total = decimal(hours[2] ?? '0') * 60;
    rest = text.slice(hours.index + hours[0].length);
    const bare = TRAILING_MINUTES.exec(rest);
    if (bare && !MINUTES.test(rest)) total += Number(bare[1]);
  }
  const minutes = MINUTES.exec(rest);
  if (minutes) {
    const value = decimal(minutes[2] ?? '0');
    // "500m" is a distance; nobody writes an eight hour hop that way.
    if (!(minutes[3]?.toLowerCase() === 'm' && value >= 200 && total === null)) total = (total ?? 0) + value;
  }
  return total === null ? null : Math.round(total);
}

const CURRENCY_MARK = String.raw`(?:[$€£¥₩₹₽₺₫฿₱₪]|zł|kč|\b(?:usd|eur|gbp|jpy|chf|cad|aud|cny|inr|thb|mxn|brl|sek|nok|dkk)\b)`;
const AMOUNT = String.raw`\d[\d.,]*`;
const PRICE_AFTER_MARK = new RegExp(
  `${CURRENCY_MARK}\\s*(${AMOUNT})(?:\\s*[-–]\\s*(?:${CURRENCY_MARK})?\\s*(${AMOUNT}))?`,
  'i',
);
const PRICE_BEFORE_MARK = new RegExp(`(?:(${AMOUNT})\\s*[-–]\\s*)?(${AMOUNT})\\s*${CURRENCY_MARK}`, 'i');
const BARE_PRICE = new RegExp(`^\\s*(?:~|≈|approx\\.?|about|ca\\.?)?\\s*(${AMOUNT})\\s*$`, 'i');

function priceOf(...values: Array<string | undefined>): number | undefined {
  const amounts = values
    .filter((v): v is string => v !== undefined)
    .map((v) => parseLocalizedNumber(v.replace(/[.,]+$/, '')))
    .filter((v): v is number => v !== null);
  return amounts.length > 0 ? Math.max(...amounts) : undefined;
}

function parseCost(segment: string): number | undefined {
  const bracketed = [...segment.matchAll(/\(([^)]*)\)/g)].map((m) => m[1] ?? '');
  for (const text of [...bracketed, segment.replace(/\([^)]*\)/g, ' ')]) {
    const after = PRICE_AFTER_MARK.exec(text);
    if (after) return priceOf(after[1], after[2]);
    const before = PRICE_BEFORE_MARK.exec(text);
    if (before) return priceOf(before[1], before[2]);
  }
  // Checked after prices, so that "$15, free cancellation" is not read as free.
  if (/\bfree\b/i.test(segment)) return 0;
  // A number on its own counts only inside brackets: elsewhere it may be a line number.
  for (const text of bracketed) {
    const bare = BARE_PRICE.exec(text);
    if (bare) return priceOf(bare[1]);
  }
  return undefined;
}

/** The mode name is whatever precedes the colon, the dash or the first number. */
function splitModeName(segment: string): { name: string; details: string } {
  const colon = segment.indexOf(':');
  if (colon > 0) return { name: segment.slice(0, colon), details: segment.slice(colon + 1) };
  const match = /^([^\d(~≈]+?)\s*(?:[-–—]\s*)?(?=[\d(~≈]|approx|about)/i.exec(segment);
  if (match) return { name: match[1] ?? segment, details: segment.slice(match[0].length) };
  return { name: segment, details: segment };
}

/**
 * Parses strings such as `"Walk: 15m (Free) | Uber: 5m ($12) | Metro: 10m ($2)"`. Segments without
 * a readable duration ("End of Day") are dropped. Options are marked `source: 'llm'`.
 */
export function parseLegacyTransport(raw: string | undefined): TransportOption[] {
  if (typeof raw !== 'string') return [];
  const options: TransportOption[] = [];
  const seen = new Map<TransportKind, number>();
  for (const part of tidy(raw, MAX_LEG_CHARS).split(/[|\n;]/)) {
    const segment = part.trim();
    if (!segment) continue;
    const { name, details } = splitModeName(segment);
    const duration = parseDurationText(details);
    if (duration === null) continue;
    const label = name.replace(/\s+/g, ' ').trim().slice(0, 40) || 'Transport';
    const mode = classifyTransportMode(label);
    const count = (seen.get(mode) ?? 0) + 1;
    seen.set(mode, count);
    const cost = parseCost(details);
    options.push({
      id: count === 1 ? mode : `${mode}-${count}`,
      mode,
      label,
      durationMinutes: duration,
      ...(cost === undefined ? {} : { cost }),
      source: 'llm',
    });
  }
  return options;
}

/* ------------------------------------------------------------------ */
/* Selection                                                           */
/* ------------------------------------------------------------------ */

const MOBILITY_WALK_CAP: Readonly<Record<string, number>> = {
  limited_walking: 10,
  wheelchair: 15,
  stroller: 15,
};

/**
 * The longest walk this traveler should be offered: their own `maxWalkMinutes` (or `fallback`),
 * shortened for reduced mobility or an aversion to long walks.
 */
export function walkLimitMinutes(prefs?: TravelPreferences, fallback = DEFAULT_MAX_WALK_MINUTES): number {
  let limit = prefs?.maxWalkMinutes ?? fallback;
  const cap = prefs?.mobility ? MOBILITY_WALK_CAP[prefs.mobility] : undefined;
  if (cap !== undefined) limit = Math.min(limit, cap);
  if (prefs?.avoid?.includes('long_walks')) limit = Math.min(limit, 12);
  return limit;
}

function fastest(options: TransportOption[]): TransportOption | undefined {
  return options.reduce<TransportOption | undefined>(
    (best, option) => (!best || option.durationMinutes < best.durationMinutes ? option : best),
    undefined,
  );
}

/**
 * What to offer first when a walk is too long. A traveler who named no modes has probably not got a
 * car, unless they arrive in one.
 */
export function legPreferences(preferences: TravelPreferences, arrivalType?: string): TravelPreferences {
  if (preferences.transportModes?.length) return preferences;
  return { ...preferences, transportModes: [arrivalType === 'car' ? 'drive' : 'transit'] };
}

/** Short walk first, then the traveler's preferred modes in order, otherwise the fastest. */
export function pickDefaultOption(
  options: TransportOption[],
  prefs?: TravelPreferences,
): TransportOption | undefined {
  const limit = walkLimitMinutes(prefs);
  const tooFarToWalk = (o: TransportOption) => o.mode === 'walk' && o.durationMinutes > limit;
  const walk = fastest(options.filter((o) => o.mode === 'walk'));
  if (walk && !tooFarToWalk(walk)) return walk;

  for (const preferred of prefs?.transportModes ?? []) {
    const match = fastest(
      options.filter(
        (o) => !tooFarToWalk(o) && (o.mode === preferred || (preferred === 'drive' && o.mode === 'taxi')),
      ),
    );
    if (match) return match;
  }

  const reducedMobility = Boolean(prefs?.mobility && prefs.mobility !== 'none');
  const usable = options.filter((o) => !tooFarToWalk(o) && !(reducedMobility && o.mode === 'bicycle'));
  return fastest(usable.length > 0 ? usable : options);
}

/** The option the traveler chose, falling back to the default choice. */
export function getSelectedOption(leg: TravelLeg | undefined): TransportOption | undefined {
  if (!leg) return undefined;
  return leg.options.find((o) => o.id === leg.selectedOptionId) ?? pickDefaultOption(leg.options);
}

/** What a journey nobody has looked up yet is taken for. */
export const UNKNOWN_LEG_MINUTES = 15;

/** Travel time from this activity to the next one, or `fallback` when no leg is known. */
export function legMinutes(activity: Activity, fallback = UNKNOWN_LEG_MINUTES): number {
  return getSelectedOption(activity.leg)?.durationMinutes ?? fallback;
}
