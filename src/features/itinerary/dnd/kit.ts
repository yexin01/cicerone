/**
 * The drag and drop parts the timeline renders. The real ones (and the library behind them) load
 * only for trips that can be edited; see `DragLayer.tsx` and `static.tsx`.
 */

import { createContext, type ComponentType, type ReactNode } from 'react';
import type { DragSource } from '../model/drag.ts';

export interface HandleProps {
  source: DragSource;
  /** Accessible name, e.g. "Drag Duomo to reorder". */
  label: string;
  /** Position of the stop, so that keyboard dragging can skip the gap right below it. */
  dayNumber?: number;
  index?: number;
  focusKey?: string;
}

export interface SlotProps {
  dayNumber: number;
  index: number;
  className?: string;
  children?: ReactNode;
}

export interface DayTargetProps {
  dayNumber: number;
  className?: string;
  children?: ReactNode;
}

export interface DragKit {
  Handle: ComponentType<HandleProps>;
  Slot: ComponentType<SlotProps>;
  DayTarget: ComponentType<DayTargetProps>;
}

/** What is being dragged right now (a dnd id), so that its card can fade. */
export const DraggingContext = createContext<string | null>(null);
