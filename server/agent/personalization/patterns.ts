/**
 * What counts as a pattern, decided in code: an explicit statement, or at least two different stops
 * that point the same way with nothing against. The model only phrases what passes.
 */
import { updateAffinities } from '../../../shared/personalization.ts';
import type { MemoryItem, MemoryKind, PreferenceSignal, TravelerProfile } from '../../../shared/profile.ts';
import { oneLine, withoutUrls, words } from '../chat/text.ts';

export interface Pattern {
  id: string;
  source: 'signals' | 'statement';
  kind: MemoryKind;
  /** The tag or type for behaviour, the sentence for a statement. */
  topic: string;
  count: number;
  evidence: string;
}

export interface Findings {
  /** Patterns the profile does not already say, strongest first. */
  fresh: Pattern[];
  /** Existing memories that a qualifying pattern goes against. */
  contradicted: string[];
}

const MAX_PATTERNS = 8;

// every pattern is compared with every memory and preference, so all of them are bounded
const MAX_STATEMENTS = 40;
const MAX_COMPARED = 500;
const MAX_TAGS = 20;

/* Comparing short sentences -------------------------------------------------------------------- */

const FILLER = new Set(
  words(
    'i we my our me us is am are be a an the to of and or in on at for with m re ve t don do does not no ' +
      'can cannot stand have has really very absolutely generally always usually never love like enjoy ' +
      'prefer adore hate dislike avoid keen stop place would rather now actually also so much more any ' +
      'some it that this they them said',
  ),
);

export const contentWords = (text: string) => new Set(words(text).filter((word) => !FILLER.has(word)));

/** Jaccard similarity of what two lines are about. */
export function similarity(a: string, b: string): number {
  const left = contentWords(a);
  const right = contentWords(b);
  const shared = [...left].filter((word) => right.has(word)).length;
  const all = left.size + right.size - shared;
  return all === 0 ? 0 : shared / all;
}

const isSubset = (part: Set<string>, whole: Set<string>) =>
  part.size > 0 && [...part].every((w) => whole.has(w));

/** Likes and dislikes oppose each other; constraints and facts are neither. */
export const polarity = (kind: MemoryKind) => (kind === 'like' || kind === 'dislike' ? kind : 'neutral');

const opposes = (a: MemoryKind, b: MemoryKind) =>
  (a === 'like' && b === 'dislike') || (a === 'dislike' && b === 'like');

/* Behaviour ------------------------------------------------------------------------------------ */

const VERBS: Record<PreferenceSignal['kind'], string> = {
  like: 'liked',
  wishlist: 'saved',
  locked: 'locked',
  added: 'added',
  dislike: 'disliked',
  removed: 'removed',
  replaced: 'replaced',
  chat: 'mentioned',
};

interface Tally {
  /** Distinct stops by normalised title, so that one stop acted on twice is one piece of evidence. */
  like: Map<string, string>;
  dislike: Map<string, string>;
  verbs: Set<string>;
  isTag: boolean;
}

function behaviourPatterns(signals: PreferenceSignal[]): Omit<Pattern, 'id'>[] {
  const tallies = new Map<string, Tally>();
  for (const signal of signals) {
    if (!signal.activity) continue;
    const activity = { ...signal.activity, tags: signal.activity.tags?.slice(0, MAX_TAGS) };
    const title = oneLine(withoutUrls(activity.title), 60);
    const stop = words(title).join(' ');
    // the shared scoring decides which topics a signal speaks about and in which direction
    for (const [topic, score] of Object.entries(updateAffinities({}, { ...signal, activity }))) {
      if (!stop || score === 0) continue;
      const isTag = (activity.tags ?? []).some(
        (tag) =>
          tag
            .trim()
            .toLowerCase()
            .replace(/[\s_]+/g, '-') === topic,
      );
      const tally = tallies.get(topic) ?? { like: new Map(), dislike: new Map(), verbs: new Set(), isTag };
      tally[score > 0 ? 'like' : 'dislike'].set(stop, title);
      tally.verbs.add(VERBS[signal.kind]);
      tally.isTag ||= isTag;
      tallies.set(topic, tally);
    }
  }

  const found = [...tallies].flatMap(([topic, { like, dislike, verbs, isTag }]) => {
    const [kind, stops] = like.size > 0 ? (['like', like] as const) : (['dislike', dislike] as const);
    if (stops.size < 2 || (like.size > 0 && dislike.size > 0)) return [];
    const titles = [...stops.values()].slice(0, 3).join(', ');
    const name = oneLine(topic.replaceAll('-', ' '), 60);
    const evidence = oneLine(`You ${[...verbs].join(' and ')} ${stops.size} ${name} stops: ${titles}`, 300);
    return [{ topic: name, kind, count: stops.size, evidence, isTag, stops: new Set(stops.keys()) }];
  });

  // "food" says nothing more when every food stop behind it was street food
  return found
    .filter(
      (p) =>
        p.isTag || !found.some((tag) => tag.isTag && tag.kind === p.kind && isSubset(p.stops, tag.stops)),
    )
    .sort((a, b) => b.count - a.count)
    .map(({ topic, kind, count, evidence }) => ({
      source: 'signals' as const,
      topic,
      kind,
      count,
      evidence,
    }));
}

/* Statements ----------------------------------------------------------------------------------- */

const WHO = String.raw`\b(?:i|we)\s+(?:(?:really|absolutely|generally|always|usually|just|also)\s+)?`;
const AM = String.raw`\b(?:i am|i'm|we are|we're)\s+(?:(?:a|an|very|strictly|strict)\s+)?`;

const STATEMENTS: [RegExp, MemoryKind][] = [
  [
    new RegExp(
      `${AM}(?:vegetarian|vegan|pescatarian|halal|kosher|gluten|lactose|dairy|allergic|diabetic|pregnant|afraid|scared|claustrophobic)\\b`,
      'i',
    ),
    'constraint',
  ],
  [
    new RegExp(
      `${WHO}(?:have|has)\\s+(?:(?:a|an)\\s+)?(?:[\\w-]+\\s+)?(?:allergy|intolerance|bad knees?|bad back)\\b`,
      'i',
    ),
    'constraint',
  ],
  [
    new RegExp(`${WHO}(?:can't|cannot|don't|do not|never)\\s+(?:eat|drink|walk|climb|handle|manage)\\b`, 'i'),
    'constraint',
  ],
  [
    new RegExp(
      `${WHO}(?:hate|dislike|avoid|can't stand|don't like|do not like|don't enjoy|do not enjoy)\\b`,
      'i',
    ),
    'dislike',
  ],
  [new RegExp(`${AM}not (?:a )?(?:fan|keen)\\b`, 'i'), 'dislike'],
  [new RegExp(`${WHO}(?:love|like|enjoy|prefer|adore)\\b`, 'i'), 'like'],
];

/** A reaction to the plan on screen is not a lasting taste. */
const REACTION =
  /\b(?:love|like|enjoy|prefer|hate|dislike)d?\s+(?:this|that|it\b|these|those|them\b|your|day \d|the (?:plan|idea|look|sound|change|suggestion))/i;

function statementPatterns(signals: PreferenceSignal[]): Omit<Pattern, 'id'>[] {
  const found = new Map<string, Omit<Pattern, 'id'>>();
  for (const signal of signals) {
    if (signal.kind !== 'chat' || !signal.text) continue;
    for (const raw of signal.text.replaceAll('’', "'").split(/(?<=[.!?])\s+|\n+/)) {
      const sentence = oneLine(withoutUrls(raw), 200);
      if (sentence.endsWith('?') || REACTION.test(sentence)) continue;
      const kind = STATEMENTS.find(([pattern]) => pattern.test(sentence))?.[1];
      if (!kind) continue;
      const topic = sentence.replace(/[.!]+$/, '');
      found.set(words(topic).join(' '), {
        source: 'statement',
        kind,
        topic,
        count: 1,
        evidence: oneLine(`You said: "${topic}"`, 300),
      });
    }
  }
  // the most recent statements matter most
  return [...found.values()].reverse().slice(0, MAX_STATEMENTS);
}

/* Against the profile --------------------------------------------------------------------------- */

function inPreferences(pattern: Omit<Pattern, 'id'>, profile: TravelerProfile): boolean {
  const about = contentWords(pattern.topic);
  const { preferences, interests } = profile;
  if (pattern.kind === 'constraint') {
    // option ids start with the word that names them: gluten_free, nut_allergy
    const dietary = (preferences.dietary ?? []).slice(0, MAX_COMPARED);
    return dietary.some((id) => about.has(words(id.split('_')[0] ?? '')[0] ?? ''));
  }
  const listed =
    pattern.kind === 'like' ? [...(preferences.loves ?? []), ...interests] : (preferences.avoid ?? []);
  return listed.slice(0, MAX_COMPARED).some((value) => {
    const known = contentWords(value.replaceAll('_', ' '));
    return isSubset(known, about) && isSubset(about, known);
  });
}

const inMemories = (pattern: Omit<Pattern, 'id'>, memories: MemoryItem[]) =>
  memories.some(
    (memory) =>
      polarity(memory.kind) === polarity(pattern.kind) &&
      isSubset(contentWords(pattern.topic), contentWords(memory.text)),
  );

function goesAgainst(pattern: Omit<Pattern, 'id'>, memory: MemoryItem): boolean {
  if (!opposes(pattern.kind, memory.kind)) return false;
  return pattern.source === 'signals'
    ? isSubset(contentWords(pattern.topic), contentWords(memory.text))
    : similarity(pattern.topic, memory.text) >= 0.5;
}

export function findPatterns(profile: TravelerProfile, signals: PreferenceSignal[]): Findings {
  const ordered = signals.toSorted((a, b) => a.at.localeCompare(b.at));
  // the newest memories are last
  const memories = profile.memories.slice(-MAX_COMPARED);
  const all = [...statementPatterns(ordered), ...behaviourPatterns(ordered)];
  return {
    fresh: all
      .filter((p) => !inPreferences(p, profile) && !inMemories(p, memories))
      .slice(0, MAX_PATTERNS)
      .map((p, i) => ({ id: `p${i + 1}`, ...p })),
    contradicted: memories
      .filter((memory) => all.some((p) => goesAgainst(p, memory)))
      .map((memory) => memory.id),
  };
}
