import type { CollisionDetection, KeyboardCoordinateGetter } from '@dnd-kit/core';
import { describe, expect, it, vi } from 'vitest';
import type { DropTarget } from '../model/drag.ts';
import { collision, keyboardCoordinates, type DragData } from './geometry.ts';

const rect = (top: number, left = 0, width = 300, height = 20) => ({
  top,
  left,
  width,
  height,
  right: left + width,
  bottom: top + height,
});

const slot = (dayNumber: number, index: number, top: number) => ({
  id: `slot:${dayNumber}:${index}`,
  data: { kind: 'slot', dayNumber, index } as DropTarget,
  rect: rect(top),
});
const pill = (dayNumber: number, left: number) => ({
  id: `day:${dayNumber}`,
  data: { kind: 'day', dayNumber } as DropTarget,
  rect: rect(0, left, 100, 60),
});

// Day 1: gaps at 200, 300, 400 (two stops). Day 2: gaps at 600, 700.
const SLOTS = [slot(1, 0, 200), slot(1, 1, 300), slot(1, 2, 400), slot(2, 0, 600), slot(2, 1, 700)];
const PILLS = [pill(1, 100), pill(2, 210)];

type Entry = (typeof SLOTS)[number];

function containers(entries: Entry[]) {
  const list = entries.map((e) => ({
    id: e.id,
    data: { current: e.data },
    node: { current: { getBoundingClientRect: () => e.rect, scrollIntoView: vi.fn() } },
  }));
  return Object.assign(list, { getEnabled: () => list });
}

const rects = (entries: Entry[]) => new Map(entries.map((e) => [e.id, e.rect]));

/** Where the chip would be aimed for a pointer, or for a chip at `top` under keyboard control. */
function aim(entries: Entry[], at: { pointer?: [number, number]; chip?: [number, number] }) {
  const [x, y] = at.chip ?? [0, 0];
  const args = {
    droppableContainers: containers(entries),
    droppableRects: rects(entries),
    pointerCoordinates: at.pointer ? { x: at.pointer[0], y: at.pointer[1] } : null,
    collisionRect: rect(y, x),
  } as unknown as Parameters<CollisionDetection>[0];
  return collision(args)[0]?.id ?? null;
}

/** Presses an arrow while `over` is the target; returns what is aimed at afterwards. */
function press(code: string, over: string | null, source: DragData, entries: Entry[] = [...SLOTS, ...PILLS]) {
  const event = { code, preventDefault: vi.fn() } as unknown as KeyboardEvent;
  const args = {
    currentCoordinates: { x: 10, y: 0 },
    context: {
      active: { data: { current: source } },
      over: over ? { id: over, data: { current: entries.find((e) => e.id === over)?.data } } : null,
      droppableContainers: containers(entries),
      droppableRects: rects(entries),
    },
  } as unknown as Parameters<KeyboardCoordinateGetter>[1];
  const next = keyboardCoordinates(event, args);
  return next ? aim(entries, { chip: [next.x, next.y] }) : null;
}

const first: DragData = { kind: 'stop', activityId: 'a', dayNumber: 1, index: 0 };

describe('pointer', () => {
  it('takes the nearest gap, or a day in the strip when inside it', () => {
    expect(aim([...SLOTS, ...PILLS], { pointer: [150, 320] })).toBe('slot:1:1');
    expect(aim([...SLOTS, ...PILLS], { pointer: [150, 560] })).toBe('slot:2:0');
    expect(aim([...SLOTS, ...PILLS], { pointer: [250, 30] })).toBe('day:2');
  });

  it('means "nowhere" well away from the timeline', () => {
    expect(aim(SLOTS, { pointer: [150, 900] })).toBeNull();
    expect(aim(SLOTS, { pointer: [600, 320] })).toBeNull();
  });
});

describe('keyboard', () => {
  it('steps through the gaps, skipping the one that changes nothing', () => {
    expect(press('ArrowDown', 'slot:1:0', first)).toBe('slot:1:2');
    expect(press('ArrowDown', 'slot:1:2', first)).toBe('slot:2:0');
    expect(press('ArrowUp', 'slot:2:0', first)).toBe('slot:1:2');
    expect(press('ArrowUp', 'slot:1:0', first)).toBe('slot:1:0');
    expect(press('ArrowDown', 'slot:2:1', first)).toBe('slot:2:1');
  });

  it('jumps between days with left and right', () => {
    expect(press('ArrowRight', 'slot:1:0', first)).toBe('slot:2:0');
    // The start of the previous day.
    expect(press('ArrowLeft', 'slot:2:1', first)).toBe('slot:1:0');
    expect(press('ArrowRight', 'slot:2:0', first)).toBe('slot:2:0');
  });

  it('aims at the day strip when the other day is not on screen', () => {
    const oneDay = [...SLOTS.filter((s) => s.id.startsWith('slot:1')), ...PILLS];
    expect(press('ArrowRight', 'slot:1:0', first, oneDay)).toBe('day:2');
  });

  it('is not pulled onto a day pill by a gap hidden behind the strip', () => {
    expect(aim([slot(1, 0, 20), ...PILLS], { chip: [110, 40] })).toBe('slot:1:0');
  });

  it('leaves other keys alone', () => {
    expect(press('KeyA', 'slot:1:0', first)).toBeNull();
  });
});
