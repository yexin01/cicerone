// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { DAY_COLOR_HEX, dayColor } from './dayColors.ts';
import { THEME_COLORS } from './theme.ts';

// Vitest blanks CSS imports, so the stylesheet is read from disk. The client code is typed for the
// browser; this declares just the one Node call the test needs.
declare const process: {
  getBuiltinModule: (name: 'node:fs') => { readFileSync: (path: string, encoding: 'utf8') => string };
};
const css = process.getBuiltinModule('node:fs').readFileSync('src/index.css', 'utf8');

type Tokens = Record<string, string>;

/** Custom properties with hex values, from every block with exactly this selector (not in media). */
function tokens(selector: ':root' | '.dark'): Tokens {
  const found: Tokens = {};
  const blocks = css.matchAll(new RegExp(`^${selector.replace('.', '\\.')} \\{([^}]*)\\}`, 'gm'));
  for (const [, body = ''] of blocks) {
    for (const [, name = '', value = ''] of body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\b/gi)) {
      found[name] = value.toLowerCase();
    }
  }
  return found;
}

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [light = 0, dark = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const light = tokens(':root');
const themes: Record<'light' | 'dark', Tokens> = { light, dark: { ...light, ...tokens('.dark') } };

const surfaces = ['background', 'surface', 'surface-raised'];
const tones = ['primary', 'accent', 'success', 'warning', 'danger', 'info'];

/** [text, background] pairs that need 4.5:1. */
const textPairs: [string, string][] = [
  ...[...surfaces, 'muted'].flatMap((bg): [string, string][] => [
    ['foreground', bg],
    ['muted-foreground', bg],
  ]),
  ...tones.flatMap((tone): [string, string][] => [
    [`${tone}-foreground`, tone],
    [tone, `${tone}-subtle`],
    ['foreground', `${tone}-subtle`],
    ...surfaces.map((bg): [string, string] => [tone, bg]),
  ]),
  ['primary-foreground', 'primary-hover'],
];

/** Boundaries of controls and focus rings need 3:1 (WCAG 1.4.11). */
const uiPairs: [string, string][] = surfaces.flatMap((bg): [string, string][] => [
  ['input', bg],
  ['ring', bg],
]);

describe.each(Object.entries(themes))('%s theme contrast', (_name, theme) => {
  const value = (token: string) => {
    const found = theme[token];
    if (!found) throw new Error(`--${token} is not defined as a hex colour`);
    return found;
  };

  it.each(textPairs)('%s text on %s reaches 4.5:1', (text, background) => {
    expect(contrast(value(text), value(background))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(uiPairs)('%s against %s reaches 3:1', (part, background) => {
    expect(contrast(value(part), value(background))).toBeGreaterThanOrEqual(3);
  });

  it.each(DAY_COLOR_HEX.map((_, index) => index + 1))(
    'day %i keeps its number readable and its line visible',
    (day) => {
      const colour = value(`day-${day}`);
      expect(contrast(value(`day-${day}-foreground`), colour)).toBeGreaterThanOrEqual(4.5);
      // route lines and pins against the page and cards
      expect(contrast(colour, value('background'))).toBeGreaterThanOrEqual(3);
      expect(contrast(colour, value('surface'))).toBeGreaterThanOrEqual(3);
    },
  );
});

describe('tokens mirrored in code', () => {
  it('keeps the literal day colours equal to the CSS variables', () => {
    expect(DAY_COLOR_HEX.map((_, index) => light[`day-${index + 1}`])).toEqual([...DAY_COLOR_HEX]);
    expect(dayColor(3).hex).toBe(light['day-3']);
  });

  it('keeps the browser chrome colours equal to the backgrounds', () => {
    expect(THEME_COLORS).toEqual({ light: themes.light.background, dark: themes.dark.background });
  });
});
