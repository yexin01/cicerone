/** Stand-ins where nothing can be dragged: shared trips, print and previews of a suggestion. */

import type { DragKit } from './kit.ts';

export const staticKit: DragKit = {
  Handle: () => null,
  Slot: ({ className, children }) => <div className={className}>{children}</div>,
  DayTarget: ({ className, children }) => <div className={className}>{children}</div>,
};
