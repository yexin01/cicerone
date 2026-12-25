/**
 * Country lookup by name. Only whole names match (never a prefix or a part of one), so that "Niger"
 * cannot find Nigeria; a name that two countries have an equal claim to finds nothing.
 */
import data from './countries.json' with { type: 'json' };
import otherNames from './countryNames.json' with { type: 'json' };

const LETTERS: Record<string, string> = {
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ø: 'o',
  ł: 'l',
  đ: 'd',
  ð: 'd',
  þ: 'th',
  ı: 'i',
  ħ: 'h',
};

/** Case, accents, punctuation and a leading "the" do not matter; "St." reads as "Saint". */
export function normalizeCountryName(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[ßæœøłđðþıħ]/g, (letter) => LETTERS[letter] ?? letter)
    .replace(/['’‘ʻ`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/\bst\b\.?/g, 'saint ')
    .replace(/\./g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^the /, '');
}

/**
 * Everyday names the dataset lacks or gets two answers for. `null` marks a name that is honestly
 * ambiguous.
 */
const CURATED: Record<string, string | null> = {
  congo: null, // the Republic and the Democratic Republic both go by it
  'virgin islands': null, // British or US
  america: 'US',
  usa: 'US',
  us: 'US',
  'united states of america': 'US',
  uk: 'GB',
  britain: 'GB',
  'great britain': 'GB',
  england: 'GB',
  scotland: 'GB',
  wales: 'GB',
  'northern ireland': 'GB',
  holland: 'NL',
  korea: 'KR',
  turkey: 'TR',
  bosnia: 'BA',
  'holy see': 'VA',
  'sao tome': 'ST',
  'saint maarten': 'SX',
  'cote d ivoire': 'CI',
};

/** Best claim first: the name we show, then official, native and alternative names. */
function buildIndex(): Map<string, string | null> {
  const names = otherNames.names as Record<string, string[][]>;
  const tiers: [code: string, name: string][][] = [
    data.countries.map((c) => [c.code, c.name]),
    ...[0, 1, 2].map((tier) =>
      data.countries.flatMap((c) =>
        (names[c.code]?.[tier] ?? []).map((name): [string, string] => [c.code, name]),
      ),
    ),
  ];
  const index = new Map<string, string | null>(Object.entries(CURATED));
  for (const tier of tiers) {
    const claims = new Map<string, string | null>();
    for (const [code, name] of tier) {
      const key = normalizeCountryName(name);
      if (!key || index.has(key)) continue;
      claims.set(key, claims.has(key) && claims.get(key) !== code ? null : code);
    }
    for (const [key, code] of claims) index.set(key, code);
  }
  return index;
}

let index: Map<string, string | null> | undefined;

/** The ISO 3166-1 alpha-2 code of the country called `name`, or `null`. */
export function countryCodeFor(name: string): string | null {
  index ??= buildIndex();
  return index.get(normalizeCountryName(name.slice(0, 100))) ?? null;
}
