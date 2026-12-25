/** Small, conservative string helpers for text on its way to a traveler or into a prompt. */
import { clip } from '../../lib/prompt.ts';

const BREAKING = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;

/** One clean line: no control or invisible characters, bounded. */
export function oneLine(text: string, max: number): string {
  return clip(text.replace(BREAKING, ' ').replace(/\s+/g, ' ').trim(), max);
}

/** Text written by a model must not smuggle in links: URLs are removed, link labels are kept. */
export function withoutUrls(text: string): string {
  return text
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/<?\b(?:(?:https?|ftp|javascript|data|file):|www\.)[^\s<>)\]"']+>?/gi, '')
    .replace(/\(\s*\)/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** Lower-case words without accents; a plural `s` is dropped so "museums" meets "museum". */
export function words(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((word) =>
      word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word,
    );
}

/** Words that say what kind of stop something is, not which place. */
const GENERIC_WORDS = new Set(
  words(
    'a an the at in on of to for with and or near by from your our my some al da de del di el il la le ' +
      'breakfast brunch lunch dinner supper meal snack coffee tea drinks drink aperitif aperitivo gelato ' +
      'dessert picnic treat cafe bar pub restaurant trattoria osteria pizzeria bakery market shop shopping ' +
      'store museum gallery park garden square church cathedral basilica temple shrine viewpoint view walk ' +
      'walking stroll tour visit explore exploring wander free time rest relax relaxing break nap morning ' +
      'afternoon evening night sunset sunrise day trip stop quick short long local traditional street food ' +
      'ramen sushi pizza pasta seafood tapas vegetarian vegan hotel check arrival departure old town centre center',
  ),
);

/** The words of a title that identify one particular place. `ignore` usually holds the city name. */
export function nameWords(text: string, ignore: readonly string[] = []): string[] {
  const skip = new Set(ignore.flatMap(words));
  return [...new Set(words(text).filter((word) => !GENERIC_WORDS.has(word) && !skip.has(word)))];
}

/** Whether a text mentions a stop by name (all of its identifying words, or its whole title). */
export function mentions(text: string, title: string): boolean {
  const said = new Set(words(text));
  const wanted = nameWords(title).length > 0 ? nameWords(title) : words(title);
  return wanted.length > 0 && wanted.every((word) => said.has(word));
}
