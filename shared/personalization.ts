/** Pure personalization maths: merging preferences, affinity scores and prompt-safe summaries. */

import { EVENING_TAG } from './engine/schedule.ts';
import { AVOID_OPTIONS, DIETARY_OPTIONS, INTEREST_OPTIONS } from './profile.ts';
import type { MemoryItem, PreferenceSignal, TravelerProfile } from './profile.ts';
import type { Pace, TravelPreferences } from './schemas.ts';
import { formatDuration } from './format.ts';

/** Override wins field by field; an array in the override replaces the base array. */
export function mergePreferences(base?: TravelPreferences, override?: TravelPreferences): TravelPreferences {
  const merged: Record<string, unknown> = {};
  for (const source of [base, override]) {
    for (const [key, value] of Object.entries(source ?? {})) {
      if (value !== undefined) merged[key] = Array.isArray(value) ? [...value] : value;
    }
  }
  return merged;
}

export interface PaceSettings {
  maxActivitiesPerDay: number;
  bufferMinutes: number;
  dayStart: string;
  dayEnd: string;
  label: string;
}

const PACES: Readonly<Record<Pace, PaceSettings>> = {
  relaxed: {
    maxActivitiesPerDay: 4,
    bufferMinutes: 30,
    dayStart: '10:00',
    dayEnd: '21:30',
    label: 'Relaxed',
  },
  balanced: {
    maxActivitiesPerDay: 6,
    bufferMinutes: 15,
    dayStart: '09:00',
    dayEnd: '22:00',
    label: 'Balanced',
  },
  packed: { maxActivitiesPerDay: 8, bufferMinutes: 5, dayStart: '08:30', dayEnd: '23:00', label: 'Packed' },
};

export function paceSettings(pace?: Pace): PaceSettings {
  return { ...PACES[pace ?? 'balanced'] };
}

/* ------------------------------------------------------------------ */
/* Prompt rendering                                                    */
/* ------------------------------------------------------------------ */

const MAX_PROMPT_CHARS = 3500;

/**
 * User-written text on its way into a prompt: one line, no control or invisible characters, and
 * nothing that could close or open a delimited section.
 */
function promptSafe(text: string, maxLength: number): string {
  const clean = text
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/[\p{Cf}\p{Co}\p{Cs}]+/gu, '')
    .replace(/</g, '‹')
    .replace(/>/g, '›')
    .replace(/`+/g, "'")
    .replace(/"{3,}/g, '"')
    .replace(/([#=~-])\1{2,}/g, '$1')
    .replace(/\s+/g, ' ')
    .replace(/^[\s#*=>-]+/, '')
    .trim();
  if (clean.length <= maxLength) return clean;
  // Cutting inside a surrogate pair would leave half a character behind.
  return `${clean.slice(0, maxLength - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

const humanize = (value: string) => value.replace(/_/g, ' ');

function promptList(values: string[] | undefined, maxItems = 12, maxLength = 60): string {
  return (values ?? [])
    .map((v) => promptSafe(humanize(v), maxLength))
    .filter(Boolean)
    .slice(0, maxItems)
    .join(', ');
}

const interestLabel = (id: string) => INTEREST_OPTIONS.find((o) => o.id === id)?.label ?? humanize(id);

function topAffinities(affinities: Record<string, number>, direction: 1 | -1): string[] {
  return Object.entries(affinities)
    .filter(([key, score]) => isDistinctive(key) && score * direction >= 0.3)
    .sort(([a, x], [b, y]) => (y - x) * direction || a.localeCompare(b))
    .slice(0, 8)
    .map(([key]) => key);
}

const byConfidence = (a: MemoryItem, b: MemoryItem) =>
  b.confidence - a.confidence || (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt);

/**
 * A compact block describing the traveler for an LLM prompt, one bullet per line. Trip preferences
 * override the profile. Returns "" when there is nothing to say.
 */
export function renderProfileForPrompt(
  profile: TravelerProfile | undefined,
  trip?: TravelPreferences,
  opts: { maxMemories?: number } = {},
): string {
  const prefs = mergePreferences(profile?.preferences, trip);
  const lines: string[] = [];
  const add = (label: string, value: string | undefined) => {
    if (value) lines.push(`- ${label}: ${value}`);
  };

  add('Pace', prefs.pace);
  add('Budget style', prefs.budgetStyle);
  add('Dietary needs (must respect)', promptList(prefs.dietary, 10, 40));
  add(
    'Mobility needs (must respect)',
    prefs.mobility && prefs.mobility !== 'none' ? humanize(prefs.mobility) : undefined,
  );
  add('Longest acceptable walk', prefs.maxWalkMinutes ? formatDuration(prefs.maxWalkMinutes) : undefined);
  add('Preferred ways to get around', promptList(prefs.transportModes));
  add(
    'Usual day',
    prefs.dayStart || prefs.dayEnd ? `${prefs.dayStart ?? '?'} to ${prefs.dayEnd ?? '?'}` : undefined,
  );
  const kids = prefs.kidsAges?.length ? ` with children aged ${prefs.kidsAges.join(', ')}` : '';
  add(
    'Traveling as',
    prefs.companions ? `${prefs.companions}${kids}` : kids.replace(/^ with /, '') || undefined,
  );
  add('Interests', promptList(profile?.interests.map(interestLabel)));
  add('Loves', promptList(prefs.loves));
  add('Avoid', promptList(prefs.avoid));
  add('Based in', profile?.homeCity ? promptSafe(profile.homeCity, 60) : undefined);
  add('Write in language', prefs.language ? promptSafe(prefs.language, 12) : undefined);
  add('In their words', prefs.notes ? promptSafe(prefs.notes, 400) : undefined);
  add('Tends to enjoy', promptList(topAffinities(profile?.affinities ?? {}, 1)));
  add('Tends to skip', promptList(topAffinities(profile?.affinities ?? {}, -1)));

  const memories = [...(profile?.memories ?? [])]
    .sort(byConfidence)
    .slice(0, Math.max(0, opts.maxMemories ?? 10))
    .map((m) => ({ kind: m.kind, text: promptSafe(m.text, 200) }))
    .filter((m) => m.text);
  if (memories.length > 0) {
    lines.push('- Learned about them:');
    for (const memory of memories) lines.push(`  * (${memory.kind}) ${memory.text}`);
  }

  let out = '';
  for (const line of lines) {
    if (out.length + line.length + 1 > MAX_PROMPT_CHARS) break;
    out += out ? `\n${line}` : line;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Affinities                                                          */
/* ------------------------------------------------------------------ */

/** How much each behaviour moves a score. Negative values lower it. */
const SIGNAL_WEIGHTS: Readonly<Record<PreferenceSignal['kind'], number>> = {
  like: 0.25,
  wishlist: 0.2,
  locked: 0.15,
  added: 0.15,
  dislike: -0.3,
  removed: -0.15,
  replaced: -0.15,
};

/** The activity type says less about taste than a specific tag does. */
const TYPE_WEIGHT = 0.5;
/** Structural types that are not a matter of taste. */
const NEUTRAL_TYPES = new Set(['transport', 'logistics', 'blocked', 'custom']);
/** Any plan is made of these, or the planner marks stops with them: they tell no traveler from another. */
const COMMONPLACE = new Set(['culture', 'food', 'indoor', 'outdoor', EVENING_TAG]);

/** Whether a tag or type can set one traveler apart from the next. */
export const isDistinctive = (key: string): boolean => !COMMONPLACE.has(key);
const MAX_AFFINITIES = 200;

/** `Street Food` and `street_food` are the same affinity. */
export function affinityKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .slice(0, 60);
}

function itemKeys(item: { type?: string; tags?: string[] }): Map<string, number> {
  const keys = new Map<string, number>();
  const type = item.type ? affinityKey(item.type) : '';
  if (type && !NEUTRAL_TYPES.has(type) && isDistinctive(type)) keys.set(type, TYPE_WEIGHT);
  for (const tag of item.tags ?? []) {
    const key = affinityKey(tag);
    if (key && isDistinctive(key) && key !== '__proto__') keys.set(key, 1);
  }
  return keys;
}

/** Whether a stop has anything that a taste could be about. */
export const isTelling = (item: { type?: string; tags?: string[] }): boolean => itemKeys(item).size > 0;

const clampScore = (value: number) => Math.min(1, Math.max(-1, value));

/** What is left of a score after rounding, when all that made it was taken back. */
const NOTHING = 0.001;

/**
 * New affinities after one signal. Each step covers a fraction of the remaining distance to +1 or
 * -1, so scores saturate gently and a change of heart moves them quickly. `undo` takes the step back.
 */
export function updateAffinities(
  affinities: Record<string, number>,
  signal: PreferenceSignal,
  undo = false,
): Record<string, number> {
  const next: Record<string, number> = { ...affinities };
  if (!signal.activity) return next;
  const weight = SIGNAL_WEIGHTS[signal.kind];

  for (const [key, share] of itemKeys(signal.activity)) {
    if (undo && !Object.hasOwn(next, key)) continue;
    const old = clampScore(Object.hasOwn(next, key) ? (next[key] ?? 0) : 0);
    const step = weight * share;
    const value = undo ? (old - step) / (1 - Math.abs(step)) : old + step * (step > 0 ? 1 - old : 1 + old);
    if (undo && Math.abs(value) < NOTHING) delete next[key];
    else next[key] = clampScore(Math.round(value * 10_000) / 10_000);
  }

  const entries = Object.entries(next);
  if (entries.length <= MAX_AFFINITIES) return next;
  // Keep the profile bounded by forgetting the weakest signals.
  return Object.fromEntries(
    entries.sort(([, a], [, b]) => Math.abs(b) - Math.abs(a)).slice(0, MAX_AFFINITIES),
  );
}

const INTEREST_TYPES: Readonly<Record<string, string>> = {
  food: 'food',
  coffee: 'food',
  history: 'culture',
  art: 'culture',
  architecture: 'culture',
  nature: 'nature',
  adventure: 'nature',
  nightlife: 'nightlife',
  music: 'nightlife',
  shopping: 'shopping',
  relaxation: 'leisure',
};

/** How well a candidate suits this traveler, from -1 (avoid) to 1 (ideal). 0 = no opinion. */
export function scoreForProfile(item: { type?: string; tags?: string[] }, profile?: TravelerProfile): number {
  if (!profile) return 0;
  const keys = itemKeys(item);
  let weighted = 0;
  let weights = 0;
  for (const [key, share] of keys) {
    if (!Object.hasOwn(profile.affinities, key)) continue;
    weighted += (profile.affinities[key] ?? 0) * share;
    weights += share;
  }
  let score = weights > 0 ? weighted / weights : 0;

  const tags = new Set((item.tags ?? []).map(affinityKey));
  if (profile.preferences.loves?.some((v) => tags.has(affinityKey(v)))) score += 0.4;
  if (profile.preferences.avoid?.some((v) => tags.has(affinityKey(v)))) score -= 0.6;
  if (item.type && profile.interests.some((id) => INTEREST_TYPES[id] === item.type)) score += 0.2;
  if (profile.interests.some((id) => tags.has(affinityKey(id)))) score += 0.2;
  return clampScore(Math.round(score * 10_000) / 10_000);
}

/* ------------------------------------------------------------------ */
/* UI chips                                                            */
/* ------------------------------------------------------------------ */

const BUDGET_LABELS = {
  budget: 'Budget-friendly',
  mid: 'Mid-range',
  premium: 'Premium',
  luxury: 'Luxury',
} as const;
const MOBILITY_LABELS = {
  limited_walking: 'Limited walking',
  wheelchair: 'Wheelchair access',
  stroller: 'Stroller friendly',
} as const;

const COMPANION_LABELS = {
  solo: 'Travels solo',
  couple: 'Travels as a couple',
  family: 'Travels with family',
  friends: 'Travels with friends',
  group: 'Travels in a group',
} as const;

const optionLabel = (options: ReadonlyArray<{ id: string; label: string }>, id: string) =>
  options.find((o) => o.id === id)?.label ?? humanize(id).replace(/^\p{Ll}/u, (c) => c.toUpperCase());

/** Short human-readable facts about the profile, most constraining first. */
export function summarizeProfile(profile: TravelerProfile): string[] {
  const prefs = profile.preferences;
  const chips: string[] = [];
  if (prefs.pace) chips.push(`${PACES[prefs.pace].label} pace`);
  if (prefs.budgetStyle) chips.push(BUDGET_LABELS[prefs.budgetStyle]);
  for (const id of prefs.dietary ?? []) chips.push(optionLabel(DIETARY_OPTIONS, id));
  if (prefs.mobility && prefs.mobility !== 'none') chips.push(MOBILITY_LABELS[prefs.mobility]);
  if (prefs.maxWalkMinutes) chips.push(`Walks up to ${formatDuration(prefs.maxWalkMinutes)}`);
  if (prefs.companions) chips.push(COMPANION_LABELS[prefs.companions]);
  for (const id of prefs.avoid ?? []) chips.push(`Avoids ${optionLabel(AVOID_OPTIONS, id).toLowerCase()}`);
  for (const love of prefs.loves ?? []) chips.push(`Loves ${humanize(love)}`);
  for (const id of profile.interests) chips.push(interestLabel(id));
  return [...new Set(chips.map((c) => promptSafe(c, 48)))].filter(Boolean).slice(0, 12);
}
