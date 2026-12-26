/**
 * Currency codes and tolerant amount parsing for data written by people, models and v1 of the app.
 */

/** Used when the runtime cannot enumerate ISO 4217 codes itself. */
const COMMON_CODES = [
  'AED',
  'ARS',
  'AUD',
  'BGN',
  'BRL',
  'CAD',
  'CHF',
  'CLP',
  'CNY',
  'COP',
  'CZK',
  'DKK',
  'EGP',
  'EUR',
  'GBP',
  'HKD',
  'HUF',
  'IDR',
  'ILS',
  'INR',
  'ISK',
  'JPY',
  'KRW',
  'MAD',
  'MXN',
  'MYR',
  'NOK',
  'NZD',
  'PEN',
  'PHP',
  'PLN',
  'RON',
  'RSD',
  'RUB',
  'SAR',
  'SEK',
  'SGD',
  'THB',
  'TRY',
  'TWD',
  'UAH',
  'USD',
  'VND',
  'ZAR',
];

const KNOWN_CODES = new Set<string>([
  ...COMMON_CODES,
  ...(typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('currency') : []),
]);

/** Every currency this runtime knows, in alphabetical order. */
export const CURRENCY_CODES: readonly string[] = [...KNOWN_CODES].sort();

/** Longest symbols first so that "US$" wins over "$". */
const SYMBOLS: ReadonlyArray<readonly [string, string]> = [
  ['us$', 'USD'],
  ['ca$', 'CAD'],
  ['au$', 'AUD'],
  ['nz$', 'NZD'],
  ['hk$', 'HKD'],
  ['mx$', 'MXN'],
  ['cn¥', 'CNY'],
  ['jp¥', 'JPY'],
  ['a$', 'AUD'],
  ['c$', 'CAD'],
  ['s$', 'SGD'],
  ['r$', 'BRL'],
  ['$', 'USD'],
  ['€', 'EUR'],
  ['£', 'GBP'],
  ['¥', 'JPY'],
  ['￥', 'JPY'],
  ['₩', 'KRW'],
  ['₹', 'INR'],
  ['₽', 'RUB'],
  ['₺', 'TRY'],
  ['₫', 'VND'],
  ['฿', 'THB'],
  ['₱', 'PHP'],
  ['₪', 'ILS'],
  ['zł', 'PLN'],
  ['kč', 'CZK'],
  ['ft', 'HUF'],
  ['kr', 'SEK'],
  ['fr', 'CHF'],
];

const WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\beuros?\b/i, 'EUR'],
  [/\b(us )?dollars?\b/i, 'USD'],
  [/\b(pounds?|sterling)\b/i, 'GBP'],
  [/\byen\b/i, 'JPY'],
  [/\bfrancs?\b/i, 'CHF'],
];

/** Real codes that are also everyday words ("ALL IN", "TRY"). */
const AMBIGUOUS_CODES: ReadonlySet<string> = new Set([
  'ALL',
  'TRY',
  'TOP',
  'CUP',
  'GEL',
  'MOP',
  'MAD',
  'PEN',
]);

/** Budgets are a few words; longer text is cut so that untrusted input stays cheap to scan. */
const MAX_TEXT_CHARS = 300;
const tidy = (text: string) => text.slice(0, MAX_TEXT_CHARS).replace(/\s+/g, ' ');

/** "€" -> "EUR", "usd" -> "USD". Returns `undefined` for anything that is not a currency. */
export function currencyFromSymbol(sym: string): string | undefined {
  if (typeof sym !== 'string') return undefined;
  const trimmed = sym.trim();
  if (/^[a-z]{3}$/i.test(trimmed)) {
    const code = trimmed.toUpperCase();
    if (KNOWN_CODES.has(code)) return code;
  }
  const lower = trimmed.toLowerCase();
  return SYMBOLS.find(([symbol]) => symbol === lower)?.[1];
}

/** Finds a currency mentioned anywhere inside a longer text. */
export function detectCurrency(input: string): string | undefined {
  if (typeof input !== 'string') return undefined;
  const text = tidy(input);
  // Most to least certain: an upper-case code, a symbol, then a code that sits next to a number.
  for (const match of text.matchAll(/(?<![A-Za-z])[A-Z]{3}(?![A-Za-z])/g)) {
    if (KNOWN_CODES.has(match[0]) && !AMBIGUOUS_CODES.has(match[0])) return match[0];
  }
  const lower = text.toLowerCase();
  for (const [symbol, code] of SYMBOLS) {
    // Letter symbols ("kr", "ft", "fr", "zł") only count when they stand alone.
    const lettersOnly = /^\p{L}+$/u.test(symbol);
    if (
      lettersOnly ? new RegExp(`(?<!\\p{L})${symbol}(?!\\p{L})`, 'u').test(lower) : lower.includes(symbol)
    ) {
      return code;
    }
  }
  const adjacent = /\d\s*k?\s*([a-z]{3})(?![a-z])|(?<![a-z])([a-z]{3})\s*\d/gi;
  for (const match of text.matchAll(adjacent)) {
    const written = match[1] ?? match[2] ?? '';
    const code = written.toUpperCase();
    // In lower case an ambiguous code is far more likely to be the word.
    if (KNOWN_CODES.has(code) && (written === code || !AMBIGUOUS_CODES.has(code))) return code;
  }
  return WORDS.find(([pattern]) => pattern.test(text))?.[1];
}

/**
 * Reads one number written with either English or European separators:
 * "3,000", "3.000", "1.500,50", "1,500.50", "2,50", "1 500".
 */
export function parseLocalizedNumber(raw: string): number | null {
  let text = raw.replace(/[\s\u00a0\u202f'’]/g, '');
  if (!/^\d[\d.,]*$/.test(text)) return null;
  const lastDot = text.lastIndexOf('.');
  const lastComma = text.lastIndexOf(',');
  if (lastDot !== -1 && lastComma !== -1) {
    const decimal = lastDot > lastComma ? '.' : ',';
    const grouping = decimal === '.' ? ',' : '.';
    text = text.split(grouping).join('').replace(decimal, '.');
  } else if (lastDot !== -1 || lastComma !== -1) {
    const separator = lastDot !== -1 ? '.' : ',';
    const groups = text.split(separator);
    const isGrouping = groups.length > 2 || (groups[1]?.length === 3 && groups[0] !== '0');
    text = isGrouping ? groups.join('') : groups.join('.');
  }
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

const AMOUNT = /\d(?:[\d.,'’]|[ \u00a0\u202f](?=\d{3}(?!\d)))*(?:\s?k(?![a-z]))?/gi;

/** Every amount in a text, with a trailing "k" meaning thousands. */
export function extractAmounts(text: string): number[] {
  const amounts: number[] = [];
  for (const match of tidy(text).matchAll(AMOUNT)) {
    const thousands = /k$/i.test(match[0]);
    const value = parseLocalizedNumber(match[0].replace(/\s?k$/i, '').replace(/[.,'’]+$/, ''));
    if (value !== null) amounts.push(thousands ? value * 1000 : value);
  }
  return amounts;
}

/**
 * Parses the free-text budget of v1 ("$3000", "3.000 €", "2k usd"). A range keeps its upper bound,
 * because a budget is a ceiling.
 */
export function parseLegacyBudget(text: string | undefined): { amount?: number; currency?: string } {
  if (typeof text !== 'string') return {};
  const result: { amount?: number; currency?: string } = {};
  const amounts = extractAmounts(text);
  if (amounts.length > 0) result.amount = Math.max(...amounts.slice(0, 2));
  const currency = detectCurrency(text);
  if (currency) result.currency = currency;
  return result;
}
