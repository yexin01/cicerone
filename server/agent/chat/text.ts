/** Small, conservative string helpers for text on its way to a traveler or into a prompt. */
import { clip } from '../../lib/prompt.ts';

/** Soft hyphens, zero-width spaces and the like. The two joiners are part of some scripts and emoji. */
const INVISIBLE = /(?![\u200c\u200d])\p{Cf}/gu;

/** One clean line: no control or invisible characters, bounded. */
export function oneLine(text: string, max: number): string {
  return clip(
    text
      .replace(INVISIBLE, '')
      .replace(/[\p{Cc}\s]+/gu, ' ')
      .trim(),
    max,
  );
}

/** How a link can begin. */
const SCHEMES = ['http:', 'https:', 'ftp:', 'javascript:', 'data:', 'file:', 'mailto:', 'www.'];
/** What a URL may continue with; CJK text written straight after one is not part of it. */
const URL_CHAR = String.raw`[^\s<>)\]"'\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]`;
/** Markdown finds a link after anything but a letter, as in "_www.example.com_" or "1https://…". */
const BARE_LINK = new RegExp(
  String.raw`([*_~]{0,3})<?(?<![a-z])(?:(?:https?|ftp|javascript|data|file|mailto):${URL_CHAR}+|www\.${URL_CHAR}*)>?`,
  'gi',
);
const URL_SO_FAR = new RegExp(`^${URL_CHAR}*$`);
/** An open `[label](target`, or a `]` whose target may still follow. */
const OPEN_LINK = /(?:\[[^\]\n]{0,200}(?:\](?:\([^)\n]{0,500})?)?|\](?:\([^)\n]{0,500})?)$/;

// a target stops at the next "](" and a label holds no "[", so hostile text stays linear
const LABELLED_LINK = /\[([^[\]\n]*)\]\((?:(?!\]\()[^)\n])*\)/g;
const BARE_TARGET = /\]\((?:(?!\]\()[^)\n])*\)/g;

const withoutTargets = (text: string) => text.replace(LABELLED_LINK, '$1').replace(BARE_TARGET, ']');

/** Emphasis right around a link goes with it: "**" around nothing would be left standing. */
const withoutBareLinks = (text: string) =>
  text.replace(BARE_LINK, (link: string, before: string) => {
    const after = /[*_~]{0,3}$/.exec(link)?.[0] ?? '';
    return before === after ? '' : before + after;
  });

/**
 * Markdown also links across lines ("](\n…") and by reference ("[1]: …"), and reads "htt&#112;:" or
 * "https\:" there as a URL. An escape keeps those as the plain text they look like.
 */
const inert = (text: string) => text.replace(/\](?=[(:])/g, ']\\');

/** No more than this is held back: real links are far shorter, and the work per delta stays small. */
const MAX_HELD = 2_000;

/** Where the end of a stream starts to look as if it could still grow into a link. */
function unfinishedFrom(text: string): number {
  const open = OPEN_LINK.exec(text);
  if (open) return open.index;
  const word = /\S*$/.exec(text.slice(-MAX_HELD))?.[0] ?? '';
  let cut = text.length;
  for (const { index } of word.matchAll(/<|(?<![a-z])[a-z]/gi)) {
    const rest = word.slice(index).replace(/^</, '').toLowerCase();
    const growing = SCHEMES.some(
      (scheme) => scheme.startsWith(rest) || (rest.startsWith(scheme) && URL_SO_FAR.test(rest)),
    );
    if (!growing) continue;
    cut -= word.length - index;
    break;
  }
  const emphasis = /[*_~]{0,3}$/.exec(text.slice(0, cut))?.[0] ?? '';
  return cut - emphasis.length;
}

/**
 * Removes links from text as it streams; a link can arrive split across deltas, so a piece that
 * may still become one is held back. Sources are listed by code, so an answer never needs a URL.
 * Whatever gets past this is not clickable: the chat shows links as text.
 */
export function createLinkFilter() {
  let held = '';
  /** Stands for what was passed on already, if that ended within a word: no link begins there. */
  let before = '';
  const release = (text: string): string => {
    const ready = withoutBareLinks(before + text).slice(before.length);
    if (text) before = /[a-z]$/i.test(text) ? 'x' : '';
    return inert(ready);
  };
  return {
    push(delta: string): string {
      held = withoutTargets(held + delta);
      const cut = unfinishedFrom(before + held) - before.length;
      const ready = held.slice(0, cut);
      held = held.slice(cut);
      return release(ready);
    },
    flush(): string {
      const rest = held;
      held = '';
      return release(rest);
    },
  };
}

/** Text written by a model must not smuggle in links: URLs are removed, link labels are kept. */
export function withoutUrls(text: string): string {
  return withoutBareLinks(withoutTargets(text))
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
