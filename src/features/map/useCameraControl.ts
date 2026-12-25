/**
 * Where the camera goes, for both maps. The view moves when the traveler looks at something else (a
 * day, a stop, new suggestions) and otherwise stays where they put it.
 */

import { useEffect, useEffectEvent, useRef } from 'react';
import type { LatLng } from '../../../shared/schemas.ts';
import type { Insets, MapCamera } from './canvas.ts';

/** Zoom that shows a stop with the streets around it. */
const STREET_ZOOM = 15;
/** Further out than this, a selection from outside the map zooms in. */
const FAR_ZOOM = 13;

export interface CameraInput {
  camera: MapCamera | null;
  /** Changes when the traveler looks at something else: another trip or another day. */
  viewKey: string;
  viewPoints: LatLng[];
  tripPoints: LatLng[];
  /** Changes with the set of suggestion pins. */
  previewKey: string;
  previewPoints: LatLng[];
  selected: { key: string; at: LatLng } | null;
  /** The latest "show on map" request for the selected stop. */
  focusNonce: number | null;
  animate: boolean;
  insets: () => Insets;
}

export interface CameraControl {
  fitTrip: () => void;
  fitPoints: (points: LatLng[]) => void;
  /** Call before selecting a pin on the map itself: it must not make the map jump. */
  selectingFromMap: (key: string) => void;
  /** The traveler panned or zoomed. */
  userMoved: () => void;
  resized: () => void;
  /** Moves to a point the traveler asked for, e.g. their own position, and stays there. */
  goTo: (at: LatLng) => void;
}

interface Memory {
  camera: MapCamera | null;
  viewKey: string | null;
  points: string;
  previewKey: string;
  selected: string | null;
  focusNonce: number | null;
  fromMap: string | null;
  userMoved: boolean;
}

const signature = (points: LatLng[]) => points.map((p) => `${p.lat},${p.lng}`).join(';');

export function useCameraControl(input: CameraInput): CameraControl {
  const { camera, viewKey, viewPoints, previewKey, selected, focusNonce } = input;
  const memory = useRef<Memory>({
    camera: null,
    viewKey: null,
    points: '',
    previewKey: '',
    selected: null,
    focusNonce: null,
    fromMap: null,
    userMoved: false,
  });

  const follow = useEffectEvent((map: MapCamera) => {
    const { insets, animate, previewPoints } = input;
    const state = memory.current;
    const fresh = state.camera !== map;
    if (fresh) {
      // The map may have measured itself before the page had its final shape, and a size that
      // does not change again is never reported: measure once more before the first fit.
      map.resize();
      state.camera = map;
      state.viewKey = null;
      state.previewKey = '';
      state.selected = null;
    }

    let fitted = false;
    const points = signature(viewPoints);
    if (viewPoints.length > 0) {
      if (state.viewKey !== viewKey) {
        // The first view appears as it is; later ones glide.
        map.fit(viewPoints, insets(), animate && !fresh);
        state.viewKey = viewKey;
        state.userMoved = false;
        fitted = true;
      } else if (
        state.points !== points &&
        !state.userMoved &&
        viewPoints.some((point) => !map.contains(point, insets()))
      ) {
        map.fit(viewPoints, insets(), animate);
        fitted = true;
      }
    }
    state.points = points;

    const fromMap = selected !== null && state.fromMap === selected.key;
    const changed = (selected?.key ?? null) !== state.selected;
    state.selected = selected?.key ?? null;
    if (changed) state.fromMap = null;

    if (selected && focusNonce !== null && state.focusNonce !== focusNonce) {
      state.focusNonce = focusNonce;
      map.center(selected.at, Math.max(map.zoom(), STREET_ZOOM), insets(), animate);
    } else if (selected && changed && !fitted) {
      if (!fromMap && map.zoom() < FAR_ZOOM) map.center(selected.at, STREET_ZOOM, insets(), animate);
      else map.reveal(selected.at, insets(), animate);
    }

    if (state.previewKey !== previewKey) {
      state.previewKey = previewKey;
      // Suggestions that would all be off screen are worth a look; otherwise the view stays.
      if (previewPoints.length > 0 && !previewPoints.some((point) => map.contains(point, insets()))) {
        map.fit([...previewPoints, ...viewPoints], insets(), animate);
      }
    }
  });

  const points = signature(viewPoints);
  useEffect(() => {
    if (camera) follow(camera);
    else memory.current.camera = null;
  }, [camera, viewKey, points, previewKey, selected?.key, focusNonce]);

  const { tripPoints, insets, animate } = input;

  const fitPoints = (targets: LatLng[]) => {
    if (!camera || targets.length === 0) return;
    // The traveler chose this view: nothing may override it until they look at something else.
    memory.current.userMoved = true;
    camera.fit(targets, insets(), animate);
  };

  const resized = () => {
    if (!camera) return;
    camera.resize();
    if (memory.current.userMoved) return;
    if (selected) camera.reveal(selected.at, insets(), false);
    else if (viewPoints.length > 0) camera.fit(viewPoints, insets(), false);
  };

  return {
    fitTrip: () => fitPoints(tripPoints),
    fitPoints,
    selectingFromMap: (key) => {
      memory.current.fromMap = key;
    },
    userMoved: () => {
      memory.current.userMoved = true;
    },
    resized,
    goTo: (at) => {
      memory.current.userMoved = true;
      camera?.center(at, Math.max(camera.zoom(), STREET_ZOOM), insets(), animate);
    },
  };
}
