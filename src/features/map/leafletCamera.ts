/** The camera operations on a Leaflet map. */

import L from 'leaflet';
import type { LatLng } from '../../../shared/schemas.ts';
import type { Insets, MapCamera } from './canvas.ts';

export const latLng = (at: LatLng) => L.latLng(at.lat, at.lng);

const padding = (insets: Insets) => ({
  paddingTopLeft: L.point(insets.left, insets.top),
  paddingBottomRight: L.point(insets.right, insets.bottom),
});

export function leafletCamera(map: L.Map): MapCamera {
  return {
    fit: (points, insets, animate) =>
      void map.fitBounds(L.latLngBounds(points.map(latLng)), { ...padding(insets), maxZoom: 16, animate }),
    center: (at, zoom, insets, animate) => {
      const shift = L.point((insets.right - insets.left) / 2, (insets.bottom - insets.top) / 2);
      const middle = map.unproject(map.project(latLng(at), zoom).add(shift), zoom);
      map.setView(middle, zoom, { animate });
    },
    reveal: (at, insets, animate) => void map.panInside(latLng(at), { ...padding(insets), animate }),
    contains: (at, insets) => {
      const size = map.getSize();
      const { x, y } = map.latLngToContainerPoint(latLng(at));
      return x >= insets.left && x <= size.x - insets.right && y >= insets.top && y <= size.y - insets.bottom;
    },
    zoom: () => map.getZoom(),
    resize: () => void map.invalidateSize(),
  };
}
