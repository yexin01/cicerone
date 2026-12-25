/** How a leg is drawn. Estimates never look like measured routes. */

import { dayColor, type ResolvedTheme } from '../../components/ui/index.ts';
import type { MapLine } from './mapModel.ts';

export interface LineStyle {
  color: string;
  weight: number;
  opacity: number;
  /** Lengths of dash and gap in pixels; `null` for a solid line. */
  dash: [number, number] | null;
  /** Higher is drawn above. */
  order: number;
}

/** The day colours are dark; on dark tiles they are lightened towards white. */
function lighten(hex: string, amount: number): string {
  const channel = (at: number) => {
    const value = Number.parseInt(hex.slice(at, at + 2), 16);
    return Math.round(value + (255 - value) * amount)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channel(1)}${channel(3)}${channel(5)}`;
}

/**
 * `highlightedId` is the selected or hovered stop: the leg that leads to it stands out, as the
 * timeline shows that leg just above the stop.
 */
export function lineStyle(line: MapLine, highlightedId: string | null, theme: ResolvedTheme): LineStyle {
  const hex = dayColor(line.dayNumber).hex;
  const color = theme === 'dark' ? lighten(hex, 0.4) : hex;
  const highlighted = highlightedId !== null && line.toId === highlightedId;
  const faint = line.emphasis === 'faint' && !highlighted;

  let weight = line.estimated ? 3 : line.mode === 'drive' || line.mode === 'taxi' ? 5 : 4;
  let dash: LineStyle['dash'] = null;
  if (line.estimated) dash = [7, 8];
  // Walking is dotted (round caps make each short dash a dot).
  else if (line.mode === 'walk') dash = [1, 8];

  if (line.emphasis === 'strong') weight += 1;
  if (highlighted) weight += 2;
  if (faint) weight = 2;

  return {
    color,
    weight,
    opacity: highlighted ? 1 : faint ? 0.3 : line.estimated ? 0.8 : 0.9,
    dash,
    order: highlighted ? 3 : faint ? 1 : 2,
  };
}
