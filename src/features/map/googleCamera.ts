/** The camera operations on a Google map. It has no `panInside`, so visibility is worked out here. */

import { boundsOf } from '../../../shared/engine/geo.ts';
import type { LatLng } from '../../../shared/schemas.ts';
import type { Insets, MapCamera } from './canvas.ts';
import { fromWorldPixel, worldPixel } from './projection.ts';

const MAX_FIT_ZOOM = 16;
const SINGLE_POINT_ZOOM = 15;

export function googleCamera(map: google.maps.Map): MapCamera {
  const zoom = () => map.getZoom() ?? 13;

  const center = (at: LatLng, level: number, insets: Insets, animate: boolean) => {
    const point = worldPixel(at, level);
    const middle = fromWorldPixel(
      {
        x: point.x + (insets.right - insets.left) / 2,
        y: point.y + (insets.bottom - insets.top) / 2,
      },
      level,
    );
    // `panTo` glides but cannot change the zoom.
    if (animate && level === map.getZoom()) map.panTo(middle);
    else map.moveCamera({ center: middle, zoom: level });
  };

  const contains = (at: LatLng, insets: Insets) => {
    const middle = map.getCenter();
    if (!middle) return false;
    const view = map.getDiv();
    const point = worldPixel(at, zoom());
    const origin = worldPixel(middle.toJSON(), zoom());
    const x = point.x - origin.x + view.clientWidth / 2;
    const y = point.y - origin.y + view.clientHeight / 2;
    return (
      x >= insets.left &&
      x <= view.clientWidth - insets.right &&
      y >= insets.top &&
      y <= view.clientHeight - insets.bottom
    );
  };

  return {
    fit: (points, insets, animate) => {
      const bounds = boundsOf(points);
      if (!bounds) return;
      if (bounds.south === bounds.north && bounds.west === bounds.east) {
        center({ lat: bounds.south, lng: bounds.west }, SINGLE_POINT_ZOOM, insets, animate);
        return;
      }
      // `fitBounds` has no upper limit of its own: two stops on one street would fill the screen.
      const from = worldPixel({ lat: bounds.north, lng: bounds.west }, MAX_FIT_ZOOM);
      const to = worldPixel({ lat: bounds.south, lng: bounds.east }, MAX_FIT_ZOOM);
      const { clientWidth, clientHeight } = map.getDiv();
      if (
        to.x - from.x < clientWidth - insets.left - insets.right &&
        to.y - from.y < clientHeight - insets.top - insets.bottom
      ) {
        const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
        center(fromWorldPixel(middle, MAX_FIT_ZOOM), MAX_FIT_ZOOM, insets, animate);
      } else {
        map.fitBounds(bounds, insets);
      }
    },
    center,
    reveal: (at, insets, animate) => {
      if (!contains(at, insets)) center(at, zoom(), insets, animate);
    },
    contains,
    zoom,
    // The Maps JavaScript API watches its own element.
    resize: () => {},
  };
}
