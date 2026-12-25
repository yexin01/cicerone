/** Turning outside strings into plain, visible text. Pure: also used by the import agent. */
import { clip } from '../../lib/prompt.ts';

// format, private-use, unassigned and default-ignorable code points (tags, variation selectors,
// fillers): all of them can carry text a reader never sees
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Co}\p{Cn}]/gu;
const CONTROL = /[^\P{Cc}\n]/gu;
const TAG = /<\/?[a-zA-Z!][^<>]{0,500}>/g;

/** Normalized text with invisible characters removed, single spaces and no blank lines. */
export function cleanText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(CONTROL, ' ')
    .replace(/[^\S\n]+/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

/** A short single-line value such as a title or a name: no markup, no line breaks. */
export function oneLine(text: string | undefined, max: number): string | undefined {
  if (!text) return undefined;
  const line = cleanText(clip(text, max * 4).replace(TAG, ' '))
    .replace(/\n/g, ' ')
    .replace(/ {2,}/g, ' ');
  return clip(line, max) || undefined;
}
