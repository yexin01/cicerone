const MAX_AMOUNT = 1_000_000_000;

/**
 * An amount of money as people type it: "1200", "1,200", "1.200", "1 200", "12,50", "1.234,56".
 * A single separator followed by three digits groups thousands. `null` for anything else, so that
 * nothing is ever guessed.
 */
export function parseAmount(text: string): number | null {
  const compact = text.trim().replace(/[\s'’]/g, '');
  if (!/^\d+(?:[.,]\d+)*$/.test(compact)) return null;
  const marks = compact.match(/[.,]/g) ?? [];
  const last = Math.max(compact.lastIndexOf('.'), compact.lastIndexOf(','));
  const mixed = new Set(marks).size > 1;
  const hasDecimals = mixed || (marks.length === 1 && compact.length - last - 1 !== 3);
  const whole = hasDecimals ? compact.slice(0, last) : compact;
  const groups = whole.split(/[.,]/);
  if (groups.length > 1) {
    const [first = '', ...rest] = groups;
    if (first.length > 3 || rest.some((group) => group.length !== 3)) return null;
    if (new Set(whole.match(/[.,]/g)).size > 1) return null;
  }
  const fraction = hasDecimals ? `.${compact.slice(last + 1)}` : '';
  const amount = Number(`${groups.join('')}${fraction}`);
  return amount > 0 && amount <= MAX_AMOUNT ? amount : null;
}
