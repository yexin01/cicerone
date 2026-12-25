import { describe, expect, it, vi } from 'vitest';
import { detectCurrency, extractAmounts, parseLocalizedNumber } from './currency.ts';
import { formatDistance, formatDuration, formatMoney } from './format.ts';
import { newId } from './id.ts';

describe('formatMoney', () => {
  it('drops decimals for whole amounts only', () => {
    expect(formatMoney(3000, 'USD', 'en-US')).toBe('$3,000');
    expect(formatMoney(12.5, 'EUR', 'en-US')).toBe('€12.50');
    expect(formatMoney(1200, 'JPY', 'en-US')).toBe('¥1,200');
  });

  it('never writes minus zero', () => {
    expect(formatMoney(-0, 'EUR', 'en-US')).toBe('€0');
    expect(formatMoney(-0.001, 'EUR', 'en-US')).toBe('€0');
    expect(formatMoney(-0.01, 'EUR', 'en-US')).toBe('-€0.01');
  });

  it('accepts legacy symbols and survives nonsense', () => {
    expect(formatMoney(5, '€', 'en-US')).toBe('€5');
    expect(formatMoney(5, '$', 'en-US')).toBe('$5');
    expect(formatMoney(5, 'points', 'en-US')).toBe('5 points');
    expect(formatMoney(5, '', 'en-US')).toBe('5');
    expect(formatMoney(Number.NaN, 'USD', 'en-US')).toBe('$0');
    expect(formatMoney(5, 'USD', 'not a locale!')).toContain('5');
  });
});

describe('formatDuration and formatDistance', () => {
  it('writes durations', () => {
    expect(formatDuration(0)).toBe('0 min');
    expect(formatDuration(45)).toBe('45 min');
    expect(formatDuration(60)).toBe('1 h');
    expect(formatDuration(80)).toBe('1 h 20 min');
    expect(formatDuration(-5)).toBe('0 min');
  });

  it('writes distances in both unit systems', () => {
    expect(formatDistance(42)).toBe('42 m');
    expect(formatDistance(347)).toBe('350 m');
    expect(formatDistance(999)).toBe('1 km');
    expect(formatDistance(1240)).toBe('1.2 km');
    expect(formatDistance(14_400)).toBe('14 km');
    expect(formatDistance(150, 'imperial')).toBe('490 ft');
    expect(formatDistance(1300, 'imperial')).toBe('0.8 mi');
    expect(formatDistance(Number.NaN)).toBe('0 m');
  });
});

describe('numbers', () => {
  it('reads either separator convention', () => {
    expect(parseLocalizedNumber('3,000')).toBe(3000);
    expect(parseLocalizedNumber('3.000')).toBe(3000);
    expect(parseLocalizedNumber('1.500,50')).toBe(1500.5);
    expect(parseLocalizedNumber('1,500.50')).toBe(1500.5);
    expect(parseLocalizedNumber('1,000,000')).toBe(1_000_000);
    expect(parseLocalizedNumber('2,50')).toBe(2.5);
    expect(parseLocalizedNumber('0.125')).toBe(0.125);
    expect(parseLocalizedNumber('abc')).toBeNull();
    expect(extractAmounts('from 2k to 3 000.')).toEqual([2000, 3000]);
  });
});

describe('newId', () => {
  it('is short, URL safe and unique', () => {
    const ids = new Set(Array.from({ length: 5000 }, () => newId('act')));
    expect(ids.size).toBe(5000);
    for (const id of ids) expect(id).toMatch(/^act-[0-9a-f]{16}$/);
    expect(newId()).toMatch(/^[0-9a-f]{16}$/);
    expect(newId('a b/c')).toMatch(/^abc-/);
  });

  it('works without randomUUID or any crypto at all', () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) });
    expect(newId()).toMatch(/^[0-9a-f]{16}$/);
    vi.stubGlobal('crypto', undefined);
    const a = newId();
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(newId()).not.toBe(a);
  });
});

describe('currency words', () => {
  it.each([
    ['$3000 ALL IN', 'USD'],
    ['TRY to stay under 900 €', 'EUR'],
    ['about 2000 all included', undefined],
    ['5000 TRY', 'TRY'],
    ['AUD $2000', 'AUD'],
  ])('reads the currency of %j', (text, code) => {
    expect(detectCurrency(text)).toBe(code);
  });
});
