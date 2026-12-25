import { useEffect, useEffectEvent } from 'react';
import { matchesHotkey, parseHotkey } from './hotkeys.ts';

export interface UseHotkeysOptions {
  enabled?: boolean;
  /** Also fire while typing in a field. Off by default. */
  allowInInputs?: boolean;
  /** Also fire when focus is inside a dialog, menu or listbox. Off by default. */
  allowInOverlays?: boolean;
}

const TYPING = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
const OVERLAY = 'dialog, [role="dialog"], [role="menu"], [role="listbox"]';

/** Document-level keyboard shortcuts, e.g. `useHotkeys({ 'mod+z': undo, '?': openHelp })`. */
export function useHotkeys(
  bindings: Record<string, (event: KeyboardEvent) => void>,
  { enabled = true, allowInInputs = false, allowInOverlays = false }: UseHotkeysOptions = {},
): void {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!allowInInputs && target?.closest(TYPING)) return;
    if (!allowInOverlays && target?.closest(OVERLAY)) return;
    const apple = /mac|iphone|ipad/i.test(navigator.userAgent);
    for (const [combo, handler] of Object.entries(bindings)) {
      if (matchesHotkey(event, parseHotkey(combo), apple)) {
        event.preventDefault();
        handler(event);
        return;
      }
    }
  });

  useEffect(() => {
    if (!enabled) return;
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    document.addEventListener('keydown', listener);
    return () => document.removeEventListener('keydown', listener);
  }, [enabled]);
}
