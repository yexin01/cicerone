import type { ActivityType } from '../../../shared/schemas.ts';

/** Whole words in any script, also in the plural: "parking" is no park. */
const anyOf = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})s?(?![\\p{L}\\p{N}])`, 'iu');

const HINTS: ReadonlyArray<readonly [RegExp, ActivityType]> = [
  [
    anyOf(
      'restaurant|cafe|café|coffee|bakery|bar|food|gelato|gelateria|trattoria|breakfast|brunch|lunch|dinner|tapas|ramen|pizza',
    ),
    'food',
  ],
  [
    anyOf(
      'museum|gallery|church|cathedral|basilica|monument|castle|palace|temple|shrine|theatre|theater|historic|historical|attraction|landmark',
    ),
    'culture',
  ],
  [anyOf('park|garden|viewpoint|beach|hike|lake|forest|waterfall|nature'), 'nature'],
  [anyOf('shop|shopping|market|store|boutique'), 'shopping'],
  [anyOf('night ?club|pub|cocktail|live music'), 'nightlife'],
  [anyOf('flight|train|bus|ferry|transfer|taxi'), 'transport'],
  [anyOf('check[- ]?in|check[- ]?out|luggage|hotel'), 'logistics'],
  [anyOf('nap|rest|free time|break|work|call|meeting'), 'blocked'],
];

/**
 * The kind of a stop, from the traveler's words or from what a provider calls the place. `null` when
 * nothing says.
 */
export function guessStopType(...texts: Array<string | undefined>): ActivityType | null {
  const text = texts.filter(Boolean).join(' ').replaceAll('_', ' ');
  return HINTS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

const MEALS: ReadonlyArray<readonly [RegExp, string]> = [
  [anyOf('breakfast'), '08:30'],
  [anyOf('lunch'), '12:30'],
  [anyOf('dinner|supper'), '19:30'],
];

/** The hour a meal is planned for when only the search says which one it is. */
export const mealTime = (type: ActivityType, searched = ''): { time?: string } => {
  const time = type === 'food' && MEALS.find(([pattern]) => pattern.test(searched))?.[1];
  return time ? { time } : {};
};
