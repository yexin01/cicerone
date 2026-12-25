import { useCallback, useEffectEvent, useLayoutEffect, useState } from 'react';

export interface ElementSize {
  width: number;
  height: number;
}

/**
 * Observes the size of whatever element the returned ref is attached to (also one that mounts
 * later). `onResize` suits imperative consumers such as a map calling `invalidateSize()`.
 */
export function useResizeObserver<T extends Element>(
  onResize?: (size: ElementSize) => void,
): [ref: (element: T | null) => void, size: ElementSize] {
  const [element, setElement] = useState<T | null>(null);
  const [size, setSize] = useState<ElementSize>({ width: 0, height: 0 });
  const ref = useCallback((node: T | null) => setElement(node), []);
  const notify = useEffectEvent((next: ElementSize) => onResize?.(next));

  useLayoutEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries.at(-1)?.contentRect;
      if (!rect) return;
      const next = { width: rect.width, height: rect.height };
      setSize((previous) =>
        previous.width === next.width && previous.height === next.height ? previous : next,
      );
      notify(next);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  return [ref, size];
}
