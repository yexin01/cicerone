import { describe, expect, it } from 'vitest';
import { dateTimeFormat, numberFormat } from './intl.ts';

describe('cached formatters', () => {
  it('are built once per locale and shape', () => {
    const money = { style: 'currency', currency: 'EUR' } as const;
    expect(numberFormat('en-GB', money)).toBe(numberFormat('en-GB', money));
    expect(numberFormat('de-DE', money)).not.toBe(numberFormat('en-GB', money));
    expect(dateTimeFormat('en-GB', { month: 'short' })).not.toBe(dateTimeFormat('en-GB', { month: 'long' }));
  });

  it('pass invalid input on and keep nothing of it', () => {
    expect(() => numberFormat('not a locale!', {})).toThrow(RangeError);
    expect(() => numberFormat('not a locale!', {})).toThrow(RangeError);
  });

  it('forget everything rather than grow without bound', () => {
    const first = numberFormat('en-GB', { maximumSignificantDigits: 1 });
    for (let i = 0; i < 250; i += 1) numberFormat(`en-x-n${i}`, {});
    expect(numberFormat('en-GB', { maximumSignificantDigits: 1 })).not.toBe(first);
  });
});
