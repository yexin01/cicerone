/** File names from trip titles that Windows, macOS, Linux and phones all accept. */

/** Leaves room for an extension within the 255 bytes most file systems allow. */
const MAX_BYTES = 120;
/** Device names Windows refuses, even with an extension. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/;

function fitBytes(text: string): string {
  const encoder = new TextEncoder();
  let used = 0;
  let kept = '';
  for (const char of text) {
    used += encoder.encode(char).length;
    if (used > MAX_BYTES) break;
    kept += char;
  }
  return kept;
}

export function fileSlug(title: string): string {
  const words = title
    .normalize('NFKD')
    // Accents on Latin letters go. Marks elsewhere (が, Thai vowels) are part of the letter.
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    // Invisible characters, among them the ones that reverse how a name reads.
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/(^|-)\p{M}+/gu, '$1')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '');
  const slug = fitBytes(words).replace(/-$/, '');
  if (!slug) return 'trip';
  return RESERVED.test(slug) ? `trip-${slug}` : slug;
}

export const fileName = (title: string, extension: string): string => `${fileSlug(title)}.${extension}`;
