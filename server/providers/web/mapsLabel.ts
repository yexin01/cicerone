/**
 * What a maps link writes about its place. The desktop site writes a name; the app writes one line,
 * "name, street, postcode city, country", in the order of the country. Only the name finds a place.
 */

const COMMA = /\s*[,،]+\s+/;
/** "VGR4+5MC Falafel Sahyoun, Beirut": a code in front where there is no street address. */
const PLUS_CODE = /^([2-9CFGHJMPQRVWX]{4,8})[+ ]([2-9CFGHJMPQRVWX]{2,3})(?=[\s,]|$)\s*/;
/** "Via Budassi, 3, 61029 Urbino": the second part only completes the first. */
const HOUSE_NUMBER = /^(?:s\/n|(?:n[°º.]?\s?)?\d{1,5}(?:\s?[-–/]\s?[\d\p{L}]{1,4})?\s?\p{L}?)(?:\s-\s.*)?$/iu;
/** Addresses in the Emirates are joined by dashes, not commas. */
const EMIRATES = / - (?:Dubai|Abu Dhabi|Sharjah|United Arab Emirates)$/;
const JAPAN = /^〒\s?\d{3}-?\d{4}\s+/;

/** Japan goes from large to small: prefecture, block, building, floor, and the name at the end. */
function lastInJapan(label: string): string | undefined {
  const rest = label.replace(JAPAN, '');
  const parts = rest.split(COMMA);
  if (parts.length > 1) {
    const block = parts.findIndex((part) => /^\d/.test(part));
    if (block === -1) return undefined;
    const beside = parts[block]?.replace(/^\d+(?:\s?chome)?(?:[−-]\d+)*\s*/i, '');
    return beside || parts.slice(block + 1).at(-1);
  }
  const words = rest.split(/\s+/);
  const floor = words.findLastIndex((word) => /階$|\dF$/.test(word));
  return words.slice(Math.max(floor, 0) + 1).join(' ') || words.slice(1, Math.max(floor, 0)).join(' ');
}

export function splitLabel(label: string | undefined): { name?: string; address?: string } {
  if (!label) return {};
  if (JAPAN.test(label)) {
    const name = lastInJapan(label);
    if (!name) return { name: label };
    const address = label
      .replace(name, '')
      .replace(/\s+,/g, ',')
      .replace(/[,\s]+$/, '');
    return { name, address: address || undefined };
  }

  let text = label;
  const code = PLUS_CODE.exec(label);
  // the "+" of a link reads as a space, and digits alone may be a house number
  if (code && /[A-Z]/.test(code[0])) {
    const after = label.slice(code[0].length);
    text = after && !after.startsWith(',') ? after : `${code[1]}+${code[2]}${after}`;
  }
  const dashes = EMIRATES.test(text) && !COMMA.test(text);
  const parts = text.split(dashes ? ' - ' : COMMA).filter(Boolean);
  const own = parts.length > 1 && HOUSE_NUMBER.test(parts[1] ?? '') ? 2 : 1;
  return {
    name: parts.slice(0, own).join(', ') || undefined,
    address: parts.slice(own).join(dashes ? ' - ' : ', ') || undefined,
  };
}

/**
 * Postcodes as they stand beside the town: "00153 Roma", "NSW 2000", "31-147 Kraków", "114 44 Stockholm",
 * "105-0011", "W1F 8WD", "M4E 3K7".
 */
const POSTCODE =
  /\d{5}|\d{3}-\d{4}|^\d{2}-\d{3}(?!\d)|^\d{3} \d{2}(?!\d)|^\d{4}|(?<=\b[A-Z]{2,3} )\d{4}$|\b[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}\b|\b[A-Z]\d[A-Z] \d[A-Z]\d\b/;

/** Which part has it: in the first one it is as likely the number of a house. */
const postcodePart = (parts: string[]) => parts.findLastIndex((part, i) => i > 0 && POSTCODE.test(part));

export function postcodeIn(address: string): string | undefined {
  const parts = address.split(COMMA).filter(Boolean);
  return POSTCODE.exec(parts[postcodePart(parts)] ?? '')?.[0];
}

/** The town and country an address names, for looking it up when the link has no position. */
export function townIn(address: string | undefined): string | undefined {
  const parts = (address ?? '').split(COMMA).filter(Boolean);
  const words = (part: string | undefined) =>
    (part ?? '')
      .split(/\s+/)
      .filter((word) => /\p{L}/u.test(word) && !/\d/.test(word))
      .join(' ');
  // provinces and states are abbreviated: "Roma RM", "NY 10014"
  const town = (part: string | undefined) =>
    words(part)
      .replace(/(?<![\p{L}\p{M}])[A-Z]{2,3}(?![\p{L}\p{M}])/gu, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  const at = postcodePart(parts);
  if (at === -1) {
    // "Via Roma 5, Trastevere": a number that is no postcode belongs to a street
    const named = parts.slice(-2).filter((part) => !/\d/.test(part) || POSTCODE.test(part));
    return named.map(words).filter(Boolean).join(', ') || undefined;
  }
  const country = at < parts.length - 1 ? words(parts.at(-1)) : '';
  return [town(parts[at]) || town(parts[at - 1]), country].filter(Boolean).join(', ') || undefined;
}
