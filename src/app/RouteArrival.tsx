import { useEffect } from 'react';
import type { ArrivalTracker } from './arrivalTracker.ts';
import { arriveScroll } from './scrollMemory.ts';

function focusHeading(): boolean {
  const heading = document.querySelector<HTMLElement>('main h1');
  if (!heading) return false;
  if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  return true;
}

/**
 * Rendered next to the page inside the same Suspense boundary, so its effect runs when the page's
 * code has arrived and rendered. After a navigation it restores the scroll position and moves focus
 * to the page heading, which is what a full page load would announce.
 */
export function RouteArrival({ path, tracker }: { path: string; tracker: ArrivalTracker }) {
  useEffect(() => {
    if (tracker.visit(path)) arriveScroll();
    if (!tracker.pending()) return;
    if (focusHeading()) {
      tracker.done();
      return;
    }
    // no heading yet (still loading data): focus the region now and the heading when it appears
    const main = document.getElementById('main');
    main?.focus({ preventScroll: true });
    if (!main) return;
    const observer = new MutationObserver(() => {
      if (document.activeElement !== main || focusHeading()) {
        tracker.done();
        observer.disconnect();
      }
    });
    observer.observe(main, { childList: true, subtree: true });
    const giveUp = window.setTimeout(() => observer.disconnect(), 4000);
    return () => {
      observer.disconnect();
      window.clearTimeout(giveUp);
    };
  }, [path, tracker]);
  return null;
}
