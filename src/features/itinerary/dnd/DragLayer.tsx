/** Drag and drop for the timeline: pointer, touch and keyboard, with spoken progress. */

import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Active,
  type Over,
} from '@dnd-kit/core';
import { GripVertical } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { cn, useReducedMotion } from '../../../components/ui/index.ts';
import {
  dayTargetId,
  ideaDragId,
  slotId,
  stopDragId,
  type DragSource,
  type DropTarget,
} from '../model/drag.ts';
import { collision, keyboardCoordinates, type DragData } from './geometry.ts';
import {
  DraggingContext,
  type DayTargetProps,
  type DragKit,
  type HandleProps,
  type SlotProps,
} from './kit.ts';

const sourceOf = (active: Active) => active.data.current as DragData;
const targetOf = (over: Over | null) => (over?.data.current as DropTarget | undefined) ?? null;

/* The pieces ------------------------------------------------------- */

function Handle({ source, label, dayNumber, index, focusKey }: HandleProps) {
  const id = source.kind === 'stop' ? stopDragId(source.activityId) : ideaDragId(source.key);
  const { attributes, listeners, setNodeRef } = useDraggable({
    id,
    data: { ...source, ...(dayNumber === undefined ? {} : { dayNumber, index }) },
  });
  return (
    <button
      type="button"
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      aria-label={label}
      aria-roledescription={source.kind === 'stop' ? 'draggable stop' : 'draggable place'}
      data-focus={focusKey}
      // touch-none: a finger on the handle drags, a finger anywhere else scrolls
      className="touch-target flex h-9 w-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground active:cursor-grabbing pointer-coarse:w-11"
    >
      <GripVertical aria-hidden="true" className="size-4" />
    </button>
  );
}

function Slot({ dayNumber, index, className, children }: SlotProps) {
  const target: DropTarget = { kind: 'slot', dayNumber, index };
  const { setNodeRef, isOver } = useDroppable({ id: slotId(dayNumber, index), data: target });
  return (
    <div ref={setNodeRef} className={cn('relative', className)} data-drop-slot={`${dayNumber}:${index}`}>
      {isOver ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-1/2 z-10 flex -translate-y-1/2 items-center"
        >
          <span className="size-2.5 rounded-full bg-primary" />
          <span className="h-0.5 flex-1 rounded-full bg-primary" />
        </span>
      ) : null}
      {children}
    </div>
  );
}

function DayTarget({ dayNumber, className, children }: DayTargetProps) {
  const target: DropTarget = { kind: 'day', dayNumber };
  const { setNodeRef, isOver } = useDroppable({ id: dayTargetId(dayNumber), data: target });
  return (
    <div ref={setNodeRef} className={cn(className, isOver && 'rounded-lg ring-2 ring-primary')}>
      {children}
    </div>
  );
}

const kit: DragKit = { Handle, Slot, DayTarget };

/* The layer -------------------------------------------------------- */

export interface DragLayerProps {
  titleOf: (source: DragSource) => string;
  describeTarget: (source: DragSource, target: DropTarget) => string;
  onDrop: (source: DragSource, target: DropTarget) => void;
  /** After a drop or a cancel, to put focus back. */
  onSettled: (source: DragSource) => void;
  children: (kit: DragKit) => ReactNode;
}

export default function DragLayer({ titleOf, describeTarget, onDrop, onSettled, children }: DragLayerProps) {
  const [active, setActive] = useState<{ id: string; source: DragSource } | null>(null);
  const reducedMotion = useReducedMotion();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: keyboardCoordinates,
      scrollBehavior: 'auto',
      // Tab leaves without moving anything; only Space and Enter drop.
      keyboardCodes: { start: ['Space', 'Enter'], end: ['Space', 'Enter'], cancel: ['Escape', 'Tab'] },
    }),
  );

  // The last place announced. By the time a drop is announced the trip has already changed, so the
  // place cannot be described again.
  const announced = useRef<string | null>(null);
  const where = (source: DragSource, over: Over | null) => {
    const target = targetOf(over);
    announced.current = target ? describeTarget(source, target) : null;
    return announced.current;
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
      accessibility={{
        restoreFocus: false,
        screenReaderInstructions: {
          draggable:
            'Press space or enter to pick up. Use up and down arrows to choose a place, left and right arrows to jump between days. Press space or enter to drop, escape to cancel.',
        },
        announcements: {
          onDragStart: ({ active }) => `Picked up ${titleOf(sourceOf(active))}.`,
          onDragOver: ({ active, over }) => {
            const place = where(sourceOf(active), over);
            return place ? `${titleOf(sourceOf(active))}: ${place}.` : 'Not over the plan.';
          },
          onDragEnd: ({ active, over }) =>
            targetOf(over) && announced.current
              ? `${titleOf(sourceOf(active))} dropped: ${announced.current}.`
              : 'Dropped outside the plan. Nothing moved.',
          onDragCancel: ({ active }) => `Cancelled. ${titleOf(sourceOf(active))} did not move.`,
        },
      }}
      onDragStart={({ active }) => setActive({ id: String(active.id), source: sourceOf(active) })}
      onDragEnd={({ active, over }) => {
        const source = sourceOf(active);
        const target = targetOf(over);
        setActive(null);
        if (target) onDrop(source, target);
        onSettled(source);
      }}
      onDragCancel={({ active }) => {
        setActive(null);
        onSettled(sourceOf(active));
      }}
    >
      <DraggingContext value={active?.id ?? null}>{children(kit)}</DraggingContext>
      <DragOverlay dropAnimation={null} zIndex={60}>
        {active ? (
          <div
            className={cn(
              'flex w-64 max-w-[70vw] items-center gap-2 rounded-lg border border-primary bg-surface-raised px-3 py-2 text-sm font-semibold shadow-lg',
              !reducedMotion && 'rotate-1',
            )}
          >
            <GripVertical aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{titleOf(active.source)}</span>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
