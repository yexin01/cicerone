export type Side = 'top' | 'bottom' | 'left' | 'right';
export type Align = 'start' | 'center' | 'end';

export interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface PositionOptions {
  side?: Side;
  align?: Align;
  /** Gap between anchor and floating element. */
  offset?: number;
  /** Minimum distance from the viewport edges. */
  padding?: number;
}

export interface Position {
  top: number;
  left: number;
  side: Side;
  availableWidth: number;
  availableHeight: number;
}

const opposite: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

/**
 * Places a floating box next to an anchor: flips to the other side when the preferred one is too
 * small, then slides along the edge to stay on screen. All values are viewport coordinates.
 */
export function computePosition(
  anchor: Box,
  floating: { width: number; height: number },
  viewport: Box,
  { side = 'bottom', align = 'center', offset = 8, padding = 8 }: PositionOptions = {},
): Position {
  const bounds = {
    top: viewport.top + padding,
    left: viewport.left + padding,
    bottom: viewport.top + viewport.height - padding,
    right: viewport.left + viewport.width - padding,
  };
  const space: Record<Side, number> = {
    top: anchor.top - offset - bounds.top,
    bottom: bounds.bottom - (anchor.top + anchor.height + offset),
    left: anchor.left - offset - bounds.left,
    right: bounds.right - (anchor.left + anchor.width + offset),
  };
  const vertical = side === 'top' || side === 'bottom';
  const needed = vertical ? floating.height : floating.width;
  const chosen = space[side] < needed && space[opposite[side]] > space[side] ? opposite[side] : side;

  const availableWidth = Math.max(0, vertical ? bounds.right - bounds.left : space[chosen]);
  const availableHeight = Math.max(0, vertical ? space[chosen] : bounds.bottom - bounds.top);
  const width = Math.min(floating.width, availableWidth);
  const height = Math.min(floating.height, availableHeight);

  const along = (anchorStart: number, anchorSize: number, size: number) =>
    align === 'start'
      ? anchorStart
      : align === 'end'
        ? anchorStart + anchorSize - size
        : anchorStart + (anchorSize - size) / 2;

  let top: number;
  let left: number;
  if (vertical) {
    top = chosen === 'bottom' ? anchor.top + anchor.height + offset : anchor.top - offset - height;
    left = clamp(along(anchor.left, anchor.width, width), bounds.left, bounds.right - width);
  } else {
    left = chosen === 'right' ? anchor.left + anchor.width + offset : anchor.left - offset - width;
    top = clamp(along(anchor.top, anchor.height, height), bounds.top, bounds.bottom - height);
  }
  return { top, left, side: chosen, availableWidth, availableHeight };
}
