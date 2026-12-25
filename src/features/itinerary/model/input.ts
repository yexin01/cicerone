/** Reading what a traveler types into the editor. Anything doubtful is refused, never guessed. */

const MAX_AMOUNT = 1_000_000_000;

const PATTERNS: Array<[RegExp, (text: string) => string]> = [
  // 12, 12.5, 12,50
  [/^\d+(?:[.,]\d{1,2})?$/, (t) => t.replace(',', '.')],
  // 1,200 and 1,200.50
  [/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/, (t) => t.replaceAll(',', '')],
  // 1.200 and 1.200,50
  [/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/, (t) => t.replaceAll('.', '').replace(',', '.')],
  // 1 200 and 1 200,50
  [/^\d{1,3}(?: \d{3})+(?:[.,]\d{1,2})?$/, (t) => t.replaceAll(' ', '').replace(',', '.')],
];

/** A non-negative amount of money, `null` when empty, `undefined` when it cannot be trusted. */
export function parseAmount(input: string): number | null | undefined {
  // Currency signs and codes around the number are how people write money.
  const text = input
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^(?:\p{Sc}|[A-Z]{3}) ?/u, '')
    .replace(/ ?(?:\p{Sc}|[A-Z]{3})$/u, '');
  if (text === '') return input.trim() === '' ? null : undefined;
  const match = PATTERNS.find(([pattern]) => pattern.test(text));
  if (!match) return undefined;
  const value = Number(match[1](text));
  return Number.isFinite(value) && value <= MAX_AMOUNT ? value : undefined;
}

const DURATIONS = [
  5, 10, 15, 30, 45, 60, 75, 90, 105, 120, 150, 180, 210, 240, 270, 300, 360, 420, 480, 540, 600, 720,
];

/** The lengths offered in a select, keeping one that is already on the stop. */
export function durationChoices(current?: number): number[] {
  return current === undefined || DURATIONS.includes(current)
    ? DURATIONS
    : [...DURATIONS, current].sort((a, b) => a - b);
}
