import { useLayoutEffect, type RefObject } from 'react';
import { computePosition, type Box, type PositionOptions } from './position.ts';

export interface UseFloatingOptions extends PositionOptions {
  open: boolean;
  anchorRef: RefObject<Element | null>;
  floatingRef: RefObject<HTMLElement | null>;
  /** Make the floating element at least as wide as the anchor (listboxes). */
  matchWidth?: boolean;
  /** Upper bound for the height in pixels. */
  maxHeight?: number;
}

function visibleViewport(): Box {
  // The visual viewport shrinks when an on-screen keyboard opens; the layout viewport does not.
  const visual = window.visualViewport;
  if (visual)
    return { top: visual.offsetTop, left: visual.offsetLeft, width: visual.width, height: visual.height };
  return { top: 0, left: 0, width: window.innerWidth, height: window.innerHeight };
}

/**
 * Shows a `popover="manual"` element in the top layer (so no ancestor can clip it) and keeps it
 * next to its anchor. Styles are written directly to the element to avoid render loops.
 */
export function useFloating({
  open,
  anchorRef,
  floatingRef,
  matchWidth = false,
  maxHeight,
  side,
  align,
  offset,
  padding,
}: UseFloatingOptions): void {
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const floating = floatingRef.current;
    if (!open || !anchor || !floating) return;

    if (typeof floating.showPopover === 'function') {
      try {
        floating.showPopover();
      } catch {
        // already showing, or not connected yet: the fixed positioning below still applies
      }
    }

    const update = () => {
      const rect = anchor.getBoundingClientRect();
      const style = floating.style;
      // measuring lifts the height limit, which would throw away how far the list was scrolled
      const scrolled = [floating, ...floating.querySelectorAll<HTMLElement>('*')]
        .filter((element) => element.scrollTop > 0)
        .map((element) => [element, element.scrollTop] as const);
      style.position = 'fixed';
      style.maxHeight = '';
      style.minWidth = matchWidth ? `${rect.width}px` : '';
      const position = computePosition(
        rect,
        { width: floating.offsetWidth, height: floating.offsetHeight },
        visibleViewport(),
        { side, align, offset, padding },
      );
      style.top = `${Math.round(position.top)}px`;
      style.left = `${Math.round(position.left)}px`;
      style.maxWidth = `${Math.floor(position.availableWidth)}px`;
      style.maxHeight = `${Math.floor(Math.min(position.availableHeight, maxHeight ?? Infinity))}px`;
      floating.dataset.side = position.side;
      for (const [element, top] of scrolled) element.scrollTop = top;
    };

    update();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(floating);
    observer?.observe(anchor);
    // scrolling the list itself moves nothing
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node) || !floating.contains(event.target)) update();
    };
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', update);
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('scroll', update);
    };
  }, [open, anchorRef, floatingRef, matchWidth, maxHeight, side, align, offset, padding]);
}
