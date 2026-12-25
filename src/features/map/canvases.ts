/**
 * The two map implementations, each downloaded only when it is shown. They are `let`, not `const`,
 * because a lazy component remembers a failed download: trying again needs a new one.
 */

import { lazy } from 'react';

const loadLeaflet = () =>
  lazy(() => import('./LeafletCanvas.tsx').then((module) => ({ default: module.LeafletCanvas })));
const loadGoogle = () =>
  lazy(() => import('./GoogleCanvas.tsx').then((module) => ({ default: module.GoogleCanvas })));

export let LeafletCanvas = loadLeaflet();
export let GoogleCanvas = loadGoogle();

export function reloadCanvases(): void {
  LeafletCanvas = loadLeaflet();
  GoogleCanvas = loadGoogle();
}
