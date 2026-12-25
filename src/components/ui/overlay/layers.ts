/**
 * Stack of open dismissable layers (dialogs, popovers, menus, listboxes, tooltips). Escape and
 * outside presses go to the topmost layer only, so closing a menu inside a dialog keeps the dialog.
 *
 * Escape is read in the bubble phase: a component that uses Escape for something of its own (an
 * input clearing itself) calls `preventDefault()` and the layers leave the key alone.
 */
export interface Layer {
  /** Elements that count as "inside" (the floating element, its trigger...). First one is the root. */
  elements: () => ReadonlyArray<Element | null>;
  onEscape?: () => void;
  onOutsidePress?: () => void;
  /** Presses never reach layers underneath a modal one. */
  modal?: boolean;
}

const stack: Layer[] = [];

function handleKeyDown(event: KeyboardEvent): void {
  // isComposing: Escape that only cancels an input method composition is not ours.
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
  const top = stack.at(-1);
  if (!top) return;
  // Also stops the browser's own "close request" on a modal dialog.
  event.preventDefault();
  top.onEscape?.();
}

function handlePointerDown(event: PointerEvent): void {
  const target = event.target;
  if (!(target instanceof Node)) return;
  for (const layer of [...stack].reverse()) {
    if (layer.elements().some((element) => element?.contains(target))) return;
    layer.onOutsidePress?.();
    if (layer.modal) return;
  }
}

/** Registers a layer; returns the function that removes it. */
export function pushLayer(layer: Layer): () => void {
  if (stack.length === 0) {
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown, true);
  }
  // Effects run children first, so a layer that opens together with its parent is already here.
  const root = layer.elements()[0];
  const childIndex = stack.findIndex((other) => {
    const otherRoot = other.elements()[0];
    return !!root && !!otherRoot && root !== otherRoot && root.contains(otherRoot);
  });
  if (childIndex === -1) stack.push(layer);
  else stack.splice(childIndex, 0, layer);

  return () => {
    const index = stack.indexOf(layer);
    if (index !== -1) stack.splice(index, 1);
    if (stack.length === 0) {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown, true);
    }
  };
}
