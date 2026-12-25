import { describe, expect, it } from 'vitest';
import { computePosition } from './position.ts';

const viewport = { top: 0, left: 0, width: 400, height: 600 };
const floating = { width: 200, height: 150 };

describe('computePosition', () => {
  it('centres below the anchor by default', () => {
    const anchor = { top: 100, left: 150, width: 100, height: 40 };
    expect(computePosition(anchor, floating, viewport)).toMatchObject({
      top: 148,
      left: 100,
      side: 'bottom',
    });
  });

  it('flips when the preferred side is too small and stays on screen', () => {
    const anchor = { top: 550, left: 360, width: 40, height: 40 };
    const position = computePosition(anchor, floating, viewport, { align: 'start' });
    expect(position).toMatchObject({ side: 'top', top: 392, left: 192 });
  });

  it('respects a shrunken viewport, as with an on-screen keyboard', () => {
    const anchor = { top: 100, left: 16, width: 368, height: 40 };
    const position = computePosition(
      anchor,
      { width: 368, height: 400 },
      { ...viewport, height: 300 },
      { align: 'start', offset: 6 },
    );
    expect(position.side).toBe('bottom');
    expect(position.availableHeight).toBe(146);
  });
});
