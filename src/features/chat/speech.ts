/** Text for a screen reader: a streamed reply is read out a sentence at a time, not a word. */

/** Where a sentence ends: its mark and what closes it, or a line break. */
const END = /[.!?…](?:["')\]*_]*)(?=\s)|[。！？]|\n/g;

/** Markdown marks and link targets are noise when read aloud. */
export function speakable(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The whole sentences of `text` from position `from`, and where the next call starts. When the text
 * is `finished`, what is left counts as a sentence.
 */
export function nextSentences(text: string, from: number, finished: boolean): { say: string; end: number } {
  let end = from;
  if (finished) end = Math.max(from, text.length);
  else {
    for (const match of text.slice(from).matchAll(END)) end = from + match.index + match[0].length;
  }
  return { say: speakable(text.slice(from, end)), end };
}
