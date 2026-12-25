/**
 * The eight day colours. The hex values mirror `--day-N` in src/index.css (a test keeps them equal);
 * map libraries that cannot resolve CSS variables need the literal.
 */
export const DAY_COLOR_HEX = [
  '#3466de',
  '#c4481c',
  '#1f8049',
  '#8b4fcf',
  '#976600',
  '#007c89',
  '#c2327c',
  '#61708a',
] as const;

export interface DayColor {
  /** CSS value for fills and strokes, e.g. `var(--day-1)`. */
  bg: string;
  /** CSS value for text and icons on top of `bg`. */
  fg: string;
  /** Name of the custom property, e.g. `--day-1`. */
  cssVar: string;
  /** Literal colour for map markers, polylines and canvases. */
  hex: string;
}

/** Colour of day `dayNumber` (1-based); the palette repeats after eight days. */
export function dayColor(dayNumber: number): DayColor {
  const count = DAY_COLOR_HEX.length;
  const whole = Number.isFinite(dayNumber) ? Math.trunc(dayNumber) : 1;
  const index = (((whole - 1) % count) + count) % count;
  const n = index + 1;
  return {
    bg: `var(--day-${n})`,
    fg: `var(--day-${n}-foreground)`,
    cssVar: `--day-${n}`,
    hex: DAY_COLOR_HEX[index] ?? DAY_COLOR_HEX[0],
  };
}
