/**
 * Third-party text and links made safe to pass on: plain text without markup or invisible
 * characters, bounded in length, and only http(s) URLs. It stays untrusted data all the same;
 * whoever puts it in a prompt still has to fence it (`server/lib/prompt.ts`).
 */
import { isSafeHttpUrl } from '../../../shared/links.ts';
import { clip } from '../../lib/prompt.ts';

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  middot: '·',
  bull: '•',
  deg: '°',
  times: '×',
  euro: '€',
  pound: '£',
  yen: '¥',
  copy: '©',
  reg: '®',
  trade: '™',
};

/** `&eacute;`, `&Ouml;`, `&ccedil;`...: the letter plus a combining mark. */
const ACCENTS: Record<string, string> = {
  acute: '\u0301',
  grave: '\u0300',
  circ: '\u0302',
  uml: '\u0308',
  tilde: '\u0303',
  ring: '\u030a',
  cedil: '\u0327',
};

function namedEntity(name: string): string | undefined {
  const [, letter, accent] = /^([a-z])(acute|grave|circ|uml|tilde|ring|cedil)$/i.exec(name) ?? [];
  if (letter && accent) return `${letter}${ACCENTS[accent.toLowerCase()]}`.normalize('NFC');
  return ENTITIES[name.toLowerCase()];
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (match, body: string) => {
    if (body[0] !== '#') return namedEntity(body) ?? match;
    const code = body[1]?.toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : Number(body.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
  });
}

/** Removes `open ... close` blocks in one pass; an unclosed block takes the rest of the text with it. */
function cutBlocks(text: string, open: string, close: string): string {
  const lower = text.toLowerCase();
  let out = '';
  let from = 0;
  for (;;) {
    const start = lower.indexOf(open, from);
    if (start < 0) return out + text.slice(from);
    out += `${text.slice(from, start)} `;
    const end = lower.indexOf(close, start + open.length);
    if (end < 0) return out;
    from = end + close.length;
  }
}

function stripHtml(text: string): string {
  let out = cutBlocks(text, '<!--', '-->');
  out = cutBlocks(out, '<script', '</script>');
  out = cutBlocks(out, '<style', '</style>');
  return (
    out
      .replace(/<\/?(?:br|p|div|li|ul|ol|tr|h[1-6])\b[^<>]*>/gi, '\n')
      // a letter must follow "<", so that "a < b" survives
      .replace(/<\/?[a-z][^<>]*>|<![a-z][^<>]*>/gi, '')
  );
}

/** Zero-width joiners are kept: Persian and Indic words and emoji need them. */
const INVISIBLE = /(?![\n\t\u200c\u200d])[\p{Cc}\p{Cf}]/gu;

/** Truncates at the last sentence or word that fits, never inside a surrogate pair. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const sentence = Math.max(...['. ', '.\n', '! ', '? ', '。', '\n'].map((mark) => head.lastIndexOf(mark)));
  if (sentence >= max * 0.6) return `${head.slice(0, sentence + 1).trimEnd()} …`;
  const space = head.lastIndexOf(' ');
  if (space >= max * 0.6) return `${head.slice(0, space).trimEnd()} …`;
  return clip(text, max);
}

/**
 * Plain text of at most `maxChars` characters. Anything that is not a string becomes `''`.
 * With `lines`, paragraph breaks are kept; otherwise all white space collapses to one space.
 */
export function plainText(input: unknown, maxChars: number, opts: { lines?: boolean } = {}): string {
  if (typeof input !== 'string') return '';
  // bounds the work on a hostile or enormous value; markup rarely quadruples the length of prose
  const bounded = input.slice(0, maxChars * 4 + 2_000);
  // entities first, so that encoded markup is removed like any other
  const bare = stripHtml(decodeEntities(bounded))
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(INVISIBLE, '');
  const spaced = opts.lines
    ? bare
        .replace(/[^\S\n]+/g, ' ')
        .replace(/ ?\n ?/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
    : bare.replace(/\s+/g, ' ');
  return truncate(spaced.trim(), maxChars);
}

const MAX_URL = 2_000;

/** The URL in normal form if it is an absolute http(s) URL without credentials, else `undefined`. */
export function httpUrl(input: unknown): string | undefined {
  if (typeof input !== 'string' || input.length > MAX_URL) return undefined;
  const trimmed = input.trim();
  return isSafeHttpUrl(trimmed) ? new URL(trimmed).href : undefined;
}
