import { useEffect } from 'react';

let locks = 0;
let restore: (() => void) | null = null;

function lock(): void {
  if (locks++ > 0) return;
  const root = document.documentElement;
  const { overflow, paddingRight } = root.style;
  // Keep the layout from shifting when the scrollbar disappears.
  const scrollbar = window.innerWidth - root.clientWidth;
  root.style.overflow = 'hidden';
  if (scrollbar > 0 && root.clientWidth > 0) root.style.paddingRight = `${scrollbar}px`;
  restore = () => {
    root.style.overflow = overflow;
    root.style.paddingRight = paddingRight;
  };
}

function unlock(): void {
  if (--locks > 0) return;
  restore?.();
  restore = null;
}

/** Stops the page behind a modal from scrolling. Nested locks are counted. */
export function useScrollLock(locked: boolean): void {
  useEffect(() => {
    if (!locked) return;
    lock();
    return unlock;
  }, [locked]);
}
