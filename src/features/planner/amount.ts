import { parseLocalizedNumber } from '../../../shared/currency.ts';

const MAX_AMOUNT = 1_000_000_000;

/** Digits with decimals, unless three of them follow a mark: then it is a thousands separator. */
const PLAIN = /^\d+(?:[.,](?:\d{1,2}|\d{4,}))?$/;
/** Thousands in groups of three behind one kind of mark, and decimals behind the other. */
const GROUPED = /^[1-9]\d{0,2}([.,])\d{3}(?:\1\d{3})*(?:(?!\1)[.,]\d+)?$/;

/**
 * An amount of money as people type it: "1200", "1,200", "1.200", "1 200", "12,50", "1.234,56".
 * `null` for anything that could mean something else, so that nothing is ever guessed.
 */
export function parseAmount(text: string): number | null {
  const compact = text.normalize('NFKC').replace(/[\s'’]/g, '');
  if (!PLAIN.test(compact) && !GROUPED.test(compact)) return null;
  const amount = parseLocalizedNumber(compact);
  return amount !== null && amount > 0 && amount <= MAX_AMOUNT ? amount : null;
}
