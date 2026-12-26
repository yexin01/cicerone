/** What the traveler pasted or shared: links, or text to read. Pure, so it can be shown first. */

import { isSafeHttpUrl, linksInText } from '../../../shared/links.ts';
import { isLoginWalled, isMapsLink } from './platforms.ts';

/** The most the text endpoint accepts. */
export const MAX_TEXT = 200_000;
export const MAX_URL = 2000;
/** Links read from one paste; more stay in the box. */
export const MAX_LINKS = 10;

export type PastedInput = { kind: 'link'; url: string } | { kind: 'text'; text: string; sourceUrl?: string };

export interface Detected {
  inputs: PastedInput[];
  /** Links not read this time, kept so that nothing is lost. */
  rest: string;
}

const BARE_HOST = /^(?:www\.|(?:[a-z0-9-]+\.)+[a-z]{2,}\/)/i;

/** `value` as an address to read, or null. Only http and https. */
export function asLink(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_URL || /\s/.test(trimmed)) return null;
  const address = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : BARE_HOST.test(trimmed)
      ? `https://${trimmed}`
      : null;
  if (!address || !isSafeHttpUrl(address)) return null;
  return address;
}

export const linksIn = (text: string): string[] => [
  ...new Set(
    linksInText(text)
      .map(({ url }) => url)
      .filter(isSafeHttpUrl),
  ),
];

/** A map file or a sheet of saved places: always text, whatever links it holds. */
function looksStructured(text: string): boolean {
  if (/^[<{[]/.test(text) || /^(title|name)\s*[,;\t]/i.test(text)) return true;
  // a Takeout list has its headers in the traveler's language, all but this one
  return text.split('\n', 10).some((line) => /[,;\t]\s*"?url"?\s*(?:[,;\t]|$)/i.test(line));
}

/**
 * Whether the words around a link are only what an app adds when sharing ("Look at this!"), and
 * not a caption or a note that would be lost if only the link were read.
 */
function isChatter(words: string, url: string): boolean {
  const lines = words.split('\n').filter((line) => line.trim());
  const count = words.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
  // Behind a login wall the link gives next to nothing, so any real words matter more.
  if (isLoginWalled(url)) return count <= 2;
  return count <= 8 && lines.length <= 2;
}

export function detect(raw: string): Detected {
  const text = raw.trim();
  if (!text) return { inputs: [], rest: '' };

  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const each = lines.map(asLink);
  if (each.every((url) => url !== null)) {
    const unique = [...new Set(each)];
    // a list of map links is one list of places, not a page for each
    const maps = unique.filter(isMapsLink);
    const pages = maps.length > 1 ? unique.filter((url) => !isMapsLink(url)) : unique;
    const list: PastedInput[] = maps.length > 1 ? [{ kind: 'text', text: maps.join('\n') }] : [];
    return {
      inputs: [...list, ...pages.slice(0, MAX_LINKS).map((url): PastedInput => ({ kind: 'link', url }))],
      rest: pages.slice(MAX_LINKS).join('\n'),
    };
  }

  if (!looksStructured(text)) {
    const links = linksIn(text);
    const [only] = links;
    // the words beside a map link may name its place, and the server opens the link itself
    if (links.length === 1 && only && !isMapsLink(only)) {
      const words = text.split(only).join(' ').trim();
      if (isChatter(words, only) && only.length <= MAX_URL) {
        return { inputs: [{ kind: 'link', url: only }], rest: '' };
      }
      return { inputs: [{ kind: 'text', text, sourceUrl: only }], rest: '' };
    }
  }
  return { inputs: [{ kind: 'text', text }], rest: '' };
}

/** What reading will do, said under the box before anything is sent. */
export function describeDetected({ inputs, rest }: Detected): string | null {
  const [first] = inputs;
  if (!first) return null;
  const left = rest ? ' The rest stay in the box.' : '';
  if (first.kind === 'link') {
    if (inputs.length === 1) return 'Will read the page behind this link.';
    return `Will read ${inputs.length} links, each on its own.${left}`;
  }
  if (inputs.length > 1) return `Will read the map links as one list, and each other link on its own.${left}`;
  if (first.sourceUrl) return 'Will read your words. The link is kept as their source but not opened.';
  const maps = linksIn(first.text).filter(isMapsLink);
  if (maps.length === 0) return 'Will read your text.';
  return first.text === maps.join('\n')
    ? 'Will read the places behind these map links.'
    : 'Will read your text and the map links in it.';
}

/* Shared into the app ------------------------------------------------------------------------- */

export interface SharedContent {
  url?: string;
  text?: string;
  title?: string;
}

export interface Shared {
  inputs: PastedInput[];
  /** Said to the traveler about something that was not used. */
  problem?: string;
}

const MAX_TITLE = 200;

/** Keeps line breaks and tabs, drops the other control characters a crafted link could carry. */
const clean = (value: string | null | undefined, max: number) =>
  (value ?? '')
    // eslint-disable-next-line no-control-regex -- control characters are exactly what is dropped
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);

export function readShareParams(search: string): SharedContent {
  const params = new URLSearchParams(search);
  const content: SharedContent = {};
  const url = clean(params.get('url'), MAX_URL + 1);
  const text = clean(params.get('text'), MAX_TEXT);
  const title = clean(params.get('title'), MAX_TITLE);
  if (url) content.url = url;
  if (text) content.text = text;
  if (title) content.title = title;
  return content;
}

/** What to read from a share: apps put the link in `url`, in `text`, or in both. */
export function sharedInputs({ url, text, title }: SharedContent): Shared {
  const link = url ? asLink(url) : null;
  const problem =
    url && !link
      ? `The shared link is not a web address that can be opened, so it was left alone: ${url.slice(0, 120)}`
      : undefined;
  const words = text && text !== url && text !== link ? text : '';

  if (!link) {
    const source = words || title || '';
    return { inputs: detect(source).inputs, ...(problem ? { problem } : {}) };
  }
  const extra = words
    .split(link)
    .join(' ')
    .split(url ?? link)
    .join(' ')
    .trim();
  const detected = extra ? detect(`${extra}\n${link}`).inputs : [];
  return { inputs: detected.length > 0 ? detected : [{ kind: 'link', url: link }] };
}
