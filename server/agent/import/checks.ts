/**
 * Code checks on what a model (or a file) says: plain bounded text, no links it made up, and only
 * places the material itself mentions.
 */
import { clip } from '../../lib/prompt.ts';
import { oneLine } from '../../providers/web/text.ts';

// the address may hold one level of parentheses, as in "javascript:alert(1)"
const MARKDOWN_LINK = /\[([^[\]]{0,200})\]\((?:[^()]|\([^()]{0,200}\)){0,500}\)/g;
const URL_LIKE = /\b(?:https?|ftp|data|javascript|mailto|tel):(?:\/\/)?[^\s<>"']+|\bwww\.[^\s<>"']+/gi;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const BARE_DOMAIN =
  /\b(?:[a-z0-9-]+\.)+(?:com|net|org|info|biz|io|co|app|ly|me|xyz|top|link|shop|site|online|ru|cn|tk)\b(?:\/[^\s<>"']*)?/gi;

/** A single line of plain text without markup or addresses, at most `max` characters. */
export function plain(text: string | undefined, max: number): string | undefined {
  const line = oneLine(text, max * 3);
  if (!line) return undefined;
  const stripped = line
    .replace(MARKDOWN_LINK, '$1')
    .replace(URL_LIKE, '')
    .replace(EMAIL, '')
    .replace(BARE_DOMAIN, '')
    .replace(/[*`]+|__/g, '')
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return clip(stripped, max) || undefined;
}

/** Lowercase words without accents or punctuation, for comparing. */
export function fold(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export const squash = (text: string) => fold(text).replace(/ /g, '');

/** Words that say what kind of place it is, not which one. */
export const GENERIC_WORDS = new Set(
  (
    'the a an of de del della di da la le les el los las il lo al and e y et in on at to ' +
    'restaurant ristorante trattoria osteria cafe caffe coffee bar pub hotel hostel museum museo musee ' +
    'church chiesa basilica cathedral temple shrine park parco garden gardens piazza square place ' +
    'market mercato fountain fontana tower bridge street via road avenue station shop store'
  ).split(' '),
);

/** The words of a name that tell it apart. */
export function keyWords(name: string): string[] {
  const words = fold(name).split(' ').filter(Boolean);
  const own = words.filter((word) => word.length >= 3 && !GENERIC_WORDS.has(word));
  return own.length > 0 ? own : words;
}

// scripts written without spaces between words, or, as in Korean, with endings joined to a name
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Hangul}]/u;

export interface Haystack {
  words: string;
  squashed: string;
}

export function haystack(text: string): Haystack {
  const words = ` ${fold(text)} `;
  return { words, squashed: words.replace(/ /g, '') };
}

/** The name itself stands in the material. */
export function namedIn(source: Haystack, name: string): boolean {
  const folded = fold(name);
  if (folded.length < 2) return false;
  return (
    source.words.includes(` ${folded} `) || (UNSPACED.test(folded) && source.squashed.includes(squash(name)))
  );
}

/**
 * A place counts only when the material mentions it: either its name stands there, or the model
 * quoted a passage that really is there, sharing a distinctive word with a name whose every
 * distinctive word the material uses ("Trevi Fountain" for "throw a coin at Trevi").
 */
export function supportedBy(source: Haystack, name: string, quote: string | undefined): boolean {
  if (namedIn(source, name)) return true;
  const quoted = squash(quote ?? '');
  if (quoted.length < 3 || !source.squashed.includes(quoted)) return false;
  const words = keyWords(name);
  return (
    words.every((word) => source.squashed.includes(word)) &&
    words.some((word) => word.length >= 3 && quoted.includes(word))
  );
}
