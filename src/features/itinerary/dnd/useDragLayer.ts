import { useEffect, useState, type ComponentType } from 'react';
import type { DragLayerProps } from './DragLayer.tsx';
import { staticKit } from './static.tsx';

type Layer = ComponentType<DragLayerProps>;

/** Without the drag layer everything but dragging still works. */
const WithoutDragging = ({ children }: DragLayerProps) => children(staticKit);

let loaded: Layer | null = null;
let loading: Promise<Layer> | null = null;

function load(): Promise<Layer> {
  loading ??= import('./DragLayer.tsx').then(
    (module) => (loaded = module.default),
    () => (loaded = WithoutDragging),
  );
  return loading;
}

/**
 * Drag and drop, fetched on demand: it is heavy, and of no use to someone only reading. `null` until
 * it is there. Not `React.lazy`, which would hold its fallback on screen for a moment longer than
 * needed.
 */
export function useDragLayer(wanted: boolean): Layer | null {
  const [layer, setLayer] = useState<Layer | null>(() => loaded);
  useEffect(() => {
    if (!wanted || layer) return;
    let live = true;
    void load().then((next) => {
      if (live) setLayer(() => next);
    });
    return () => {
      live = false;
    };
  }, [wanted, layer]);
  return layer;
}
