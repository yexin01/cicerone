/** Which gap the dragged thing is aimed at, by pointer or by arrow keys. */

import type { CollisionDetection, KeyboardCoordinateGetter } from '@dnd-kit/core';
import type { DragSource, DropTarget } from '../model/drag.ts';

/** What a draggable carries: what it is and, for a stop, where it starts from. */
export type DragData = DragSource & { dayNumber?: number; index?: number };

/** How far below a slot's middle the dragged chip sits while the keyboard steers it. */
const KEY_OFFSET = 10;

export const collision: CollisionDetection = ({
  droppableContainers,
  droppableRects,
  pointerCoordinates,
  collisionRect,
}) => {
  const point = pointerCoordinates ?? { x: collisionRect.left, y: collisionRect.top - KEY_OFFSET };
  const measured = droppableContainers.flatMap((container) => {
    const rect = droppableRects.get(container.id);
    const data = container.data.current as DropTarget | undefined;
    return rect && data ? [{ id: container.id, rect, data }] : [];
  });

  // A pointer has to be inside a day in the strip. The keyboard has to have been put on its middle:
  // the strip is sticky, and a gap that has scrolled underneath it is still a gap.
  const day = measured.find(({ data, rect }) => {
    if (data.kind !== 'day') return false;
    const dx = point.x - (rect.left + rect.width / 2);
    const dy = point.y - (rect.top + rect.height / 2);
    return pointerCoordinates
      ? Math.abs(dx) <= rect.width / 2 && Math.abs(dy) <= rect.height / 2
      : Math.abs(dx) <= 2 && Math.abs(dy) <= 2;
  });
  if (day) return [{ id: day.id }];

  const slots = measured.filter(({ data }) => data.kind === 'slot');
  if (pointerCoordinates) {
    // Well away from the timeline means "not here": releasing there changes nothing.
    const top = Math.min(...slots.map((s) => s.rect.top));
    const bottom = Math.max(...slots.map((s) => s.rect.top + s.rect.height));
    const left = Math.min(...slots.map((s) => s.rect.left));
    const right = Math.max(...slots.map((s) => s.rect.left + s.rect.width));
    if (point.y < top - 72 || point.y > bottom + 96 || point.x < left - 48 || point.x > right + 48) return [];
  }
  const distance = (s: (typeof slots)[number]) => Math.abs(s.rect.top + s.rect.height / 2 - point.y);
  const nearest = slots.sort((a, b) => distance(a) - distance(b))[0];
  return nearest ? [{ id: nearest.id }] : [];
};

const SIDEWAYS = new Set(['ArrowLeft', 'ArrowRight']);

/**
 * Up and down step through the gaps in reading order; left and right jump between days. When only
 * one day is on screen, left and right aim at the neighbouring days in the day strip.
 */
export const keyboardCoordinates: KeyboardCoordinateGetter = (event, { currentCoordinates, context }) => {
  const { active, over, droppableContainers, droppableRects } = context;
  const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1 }[event.code];
  if (step === undefined || !active) return;
  event.preventDefault();
  const source = active.data.current as DragData;
  const targets = droppableContainers.getEnabled().flatMap((container) => {
    const data = container.data.current as DropTarget | undefined;
    return data ? [{ id: container.id, node: container.node.current, data }] : [];
  });
  const slots = targets
    .flatMap((t) => (t.data.kind === 'slot' ? [{ ...t, data: t.data }] : []))
    // The gap below the dragged stop is the same place as the gap above it.
    .filter(({ data }) => !(data.dayNumber === source.dayNumber && data.index === (source.index ?? -2) + 1))
    .sort((a, b) => a.data.dayNumber - b.data.dayNumber || a.data.index - b.data.index);

  const current = slots.findIndex((s) => s.id === over?.id);
  let next: (typeof targets)[number] | undefined =
    slots[current === -1 ? 0 : Math.min(slots.length - 1, Math.max(0, current + step))];
  const sideways = SIDEWAYS.has(event.code);
  if (sideways) {
    const day = (over?.data.current as DropTarget | undefined)?.dayNumber ?? source.dayNumber ?? 0;
    const beyond = (list: typeof targets) =>
      list
        .filter((t) => (t.data.dayNumber - day) * step > 0)
        .sort((a, b) => (a.data.dayNumber - b.data.dayNumber) * step)[0];
    next =
      beyond(slots) ??
      beyond(targets.filter((t) => t.data.kind === 'day')) ??
      targets.find((t) => t.id === over?.id);
    next?.node?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  if (!next) return;
  const rect = sideways ? next.node?.getBoundingClientRect() : droppableRects.get(next.id);
  if (!rect) return;
  return {
    x: next.data.kind === 'day' ? rect.left + rect.width / 2 : currentCoordinates.x,
    y: rect.top + rect.height / 2 + KEY_OFFSET,
  };
};
