/**
 * Keeping the keyboard somewhere useful. A step of a dialog, or a fix that removes its own button,
 * takes the focused control away with it.
 */

import { useEffect, type RefObject } from 'react';

/** Nothing in particular has the focus: the page, or a dialog as a whole. */
export function focusIsLost(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || active.tagName === 'DIALOG';
}

/** For content that replaces what had the focus, or arrives after its dialog has opened. */
export function useClaimFocus(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (focusIsLost()) ref.current?.focus();
  }, [ref]);
}
