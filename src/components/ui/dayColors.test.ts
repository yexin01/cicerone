import { describe, expect, it } from 'vitest';
import { DAY_COLOR_HEX, dayColor } from './dayColors.ts';

describe('dayColor', () => {
  it('gives the CSS variables and literal colour of a day', () => {
    expect(dayColor(1)).toEqual({
      bg: 'var(--day-1)',
      fg: 'var(--day-1-foreground)',
      cssVar: '--day-1',
      hex: DAY_COLOR_HEX[0],
    });
  });

  it('repeats after eight days', () => {
    expect(dayColor(8).cssVar).toBe('--day-8');
    expect(dayColor(9)).toEqual(dayColor(1));
    expect(dayColor(17)).toEqual(dayColor(1));
  });

  it('never returns an undefined colour for odd input', () => {
    expect(dayColor(0)).toEqual(dayColor(8));
    expect(dayColor(2.7)).toEqual(dayColor(2));
    expect(dayColor(Number.NaN)).toEqual(dayColor(1));
  });
});
