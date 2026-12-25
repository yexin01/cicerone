/** Stand-ins where nothing can be dragged: shared trips, print and previews of a suggestion. */

import { GripVertical } from 'lucide-react';
import type { DragKit } from './kit.ts';

export const staticKit: DragKit = {
  Handle: () => null,
  Slot: ({ className, children }) => <div className={className}>{children}</div>,
  DayTarget: ({ className, children }) => <div className={className}>{children}</div>,
};

/** While drag and drop is still on its way: the same layout, with handles that do nothing yet. */
export const pendingKit: DragKit = {
  ...staticKit,
  Handle: () => (
    <span
      aria-hidden="true"
      className="touch-target flex h-9 w-7 shrink-0 items-center justify-center text-muted-foreground pointer-coarse:w-11"
    >
      <GripVertical className="size-4" />
    </span>
  ),
};
