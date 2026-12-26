/**
 * What counts as a pattern, decided in code: at least two different stops that point the same way with
 * nothing against. The model only phrases what passes.
 */
import { updateAffinities } from '../../../shared/personalization.ts';
import type { MemoryKind, PreferenceSignal, TravelerProfile } from '../../../shared/profile.ts';
import { oneLine, withoutUrls, words } from '../chat/text.ts';

export interface Pattern {
  id: string;
  kind: 'like' | 'dislike';
  /** The tag or type the stops share. */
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
    .map(({ topic, kind, count, evidence }) => ({ topic, kind, count, evidence }));
}

/* Against the profile --------------------------------------------------------------------------- */

export function findPatterns(profile: TravelerProfile, signals: PreferenceSignal[]): Findings {
  const { preferences, interests } = profile;
  // what each line is about is read once: every pattern is held against all of them
  const read = (values: string[] = []) =>
    values.slice(0, MAX_COMPARED).map((value) => contentWords(value.replaceAll('_', ' ')));
  const stated = {
    like: read([...(preferences.loves ?? []), ...interests]),
    dislike: read(preferences.avoid),
  };
  // the newest memories are last
  const memories = profile.memories
    .slice(-MAX_COMPARED)
    .map(({ id, kind, text }) => ({ id, kind, about: contentWords(text) }));
  const found = behaviourPatterns(signals.toSorted((a, b) => a.at.localeCompare(b.at))).map((pattern) => ({
    pattern,
    about: contentWords(pattern.topic),
  }));

  const fresh = found.filter(
    ({ pattern: { kind }, about }) =>
      !stated[kind].some((known) => isSubset(known, about) && isSubset(about, known)) &&
      !memories.some((memory) => memory.kind === kind && isSubset(about, memory.about)),
  );
  return {
    fresh: fresh.slice(0, MAX_PATTERNS).map(({ pattern }, i) => ({ id: `p${i + 1}`, ...pattern })),
    contradicted: memories
      .filter((memory) =>
        found.some(
          ({ pattern, about }) => opposes(pattern.kind, memory.kind) && isSubset(about, memory.about),
        ),
      )
      .map((memory) => memory.id),
  };
}
