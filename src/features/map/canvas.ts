/**
 * The contract between the shared map view and the two map libraries. The view decides what is on
 * the map and where the camera goes; a canvas only draws and reports what the traveler does.
 */

import type { LatLng } from '../../../shared/schemas.ts';
import type { ResolvedTheme } from '../../components/ui/index.ts';
import type { Offset } from './declutter.ts';
import type { LineStyle } from './lineStyle.ts';
import type { PinFace } from './pinFace.ts';

/** Space at the edges that controls and cards cover, in pixels. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface MapCamera {
  /** Shows all of these points. */
  fit: (points: LatLng[], insets: Insets, animate: boolean) => void;
  /** Puts the point in the middle of the uncovered area at this zoom. */
  center: (at: LatLng, zoom: number, insets: Insets, animate: boolean) => void;
  /** Pans, without zooming, only if the point is covered or outside. */
  reveal: (at: LatLng, insets: Insets, animate: boolean) => void;
  /** Whether the point is in the uncovered area. */
  contains: (at: LatLng, insets: Insets) => boolean;
  zoom: () => number;
  /** The box changed size. */
  resize: () => void;
}

export interface MarkerSpec {
  key: string;
  at: LatLng;
  /** Accessible name. */
  name: string;
  face: PinFace;
  /** Moves the pin off its true position so that it does not hide a neighbour. */
  offset: Offset | undefined;
  zIndex: number;
  /** Selected: announced as the current one. */
  current: boolean;
  /** `false` for context pins, which the keyboard skips (the day filter offers the same). */
  focusable: boolean;
}

export interface LineSpec {
  key: string;
  path: LatLng[];
  style: LineStyle;
}

export interface CanvasProps {
  initial: { center: LatLng; zoom: number };
  markers: MarkerSpec[];
  lines: LineSpec[];
  /** Where the traveler is, once they have shared it. */
  here: { at: LatLng; accuracyMeters?: number | undefined } | null;
  theme: ResolvedTheme;
  /** Part of a scrolling page rather than a full pane: one finger and the wheel scroll the page. */
  embedded: boolean;
  /** Markers are recreated when this changes, which keeps their tab order the plan's order. */
  layerKey: string;
  onCamera: (camera: MapCamera | null) => void;
  onZoom: (zoom: number) => void;
  /** The traveler dragged the map. */
  onUserMove: () => void;
  onBackgroundClick: () => void;
  onPinActivate: (key: string, via: 'pointer' | 'keyboard') => void;
  onPinHover: (key: string | null) => void;
  /** Map images are failing to load. */
  onTilesFailing: (failing: boolean) => void;
}
