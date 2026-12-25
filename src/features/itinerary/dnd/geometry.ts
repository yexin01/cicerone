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

  if (pointerCoordinates) {
    const day = measured.find(
      ({ data, rect }) =>
        data.kind === 'day' &&
        point.x >= rect.left &&
        point.x <= rect.left + rect.width &&
        point.y >= rect.top &&
        point.y <= rect.top + rect.height,
    );
    if (day) return [{ id: day.id }];
  }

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

/** Up and down step through the gaps in reading order; left and right jump between days. */
export const keyboardCoordinates: KeyboardCoordinateGetter = (event, { currentCoordinates, context }) => {
  const { active, over, droppableContainers, droppableRects } = context;
  const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1 }[event.code];
  if (step === undefined || !active) return;
  event.preventDefault();
  const source = active.data.current as DragData;
  const slots = droppableContainers
    .getEnabled()
    .flatMap((container) => {
      const data = container.data.current as DropTarget | undefined;
      return data?.kind === 'slot' ? [{ id: container.id, node: container.node.current, data }] : [];
    })
    // The gap below the dragged stop is the same place as the gap above it.
    .filter(({ data }) => !(data.dayNumber === source.dayNumber && data.index === (source.index ?? -2) + 1))
    .sort((a, b) => a.data.dayNumber - b.data.dayNumber || a.data.index - b.data.index);

  const current = slots.findIndex((s) => s.id === over?.id);
  let next = slots[current === -1 ? 0 : Math.min(slots.length - 1, Math.max(0, current + step))];
  if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
    const day = slots[current]?.data.dayNumber ?? source.dayNumber ?? 0;
    const others = slots.filter((s) => (s.data.dayNumber - day) * step > 0);
    const wanted = step > 0 ? others[0]?.data.dayNumber : others.at(-1)?.data.dayNumber;
    next = slots.find((s) => s.data.dayNumber === wanted) ?? slots[current];
    next?.node?.scrollIntoView({ block: 'center' });
  }
  if (!next) return;
  const measured =
    event.code === 'ArrowLeft' || event.code === 'ArrowRight'
      ? next.node?.getBoundingClientRect()
      : droppableRects.get(next.id);
  if (!measured) return;
  return { x: currentCoordinates.x, y: measured.top + measured.height / 2 + KEY_OFFSET };
};
