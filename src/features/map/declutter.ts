/**
 * Stops next door to each other (a museum and the café across the square) would hide one another.
 * Pins closer than a pin's width at the current zoom push each other apart until all can be seen
 * and pressed.
 */

import type { LatLng } from '../../../shared/schemas.ts';
import { worldPixel } from './projection.ts';

export interface Offset {
  dx: number;
  dy: number;
}

/** The closest two pin centres may be, in pixels. */
export const PIN_SPACING = 30;
const ROUNDS = 40;

/** Offsets by key, only for the pins that have to move. */
export function declutter(
  pins: ReadonlyArray<{ key: string; at: LatLng }>,
  zoom: number,
): Map<string, Offset> {
  const placed = pins.map((pin) => {
    const { x, y } = worldPixel(pin.at, zoom);
    return { key: pin.key, x, y, startX: x, startY: y };
  });

  for (let round = 0; round < ROUNDS; round++) {
    let moved = false;
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i]!;
        const b = placed[j]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const distance = Math.hypot(dx, dy);
        // Half a pixel of slack, or the pins would creep towards the spacing for ever.
        if (distance >= PIN_SPACING - 0.5) continue;
        // Pins in the very same spot part sideways, the earlier one to the left.
        const unitX = distance > 0.01 ? dx / distance : Math.cos(j - i - 1);
        const unitY = distance > 0.01 ? dy / distance : Math.sin(j - i - 1);
        const push = (PIN_SPACING - distance) / 2;
        a.x -= unitX * push;
        a.y -= unitY * push;
        b.x += unitX * push;
        b.y += unitY * push;
        moved = true;
      }
    }
    if (!moved) break;
  }

  const offsets = new Map<string, Offset>();
  for (const { key, x, y, startX, startY } of placed) {
    const offset = { dx: Math.round(x - startX), dy: Math.round(y - startY) };
    if (offset.dx !== 0 || offset.dy !== 0) offsets.set(key, offset);
  }
  return offsets;
}
