/**
 * Web Mercator with 256 px tiles, which Google and OpenStreetMap share, so that screen distances
 * can be worked out without asking a map.
 */

import type { LatLng } from '../../../shared/schemas.ts';

/** Position in pixels on the whole world as drawn at this zoom. */
export function worldPixel(at: LatLng, zoom: number): { x: number; y: number } {
  const size = 256 * 2 ** zoom;
  // Mercator stops short of the poles.
  const sin = Math.sin((Math.max(-85, Math.min(85, at.lat)) * Math.PI) / 180);
  return {
    x: ((at.lng + 180) / 360) * size,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size,
  };
}

/** The inverse of `worldPixel`. */
export function fromWorldPixel({ x, y }: { x: number; y: number }, zoom: number): LatLng {
  const size = 256 * 2 ** zoom;
  return {
    lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / size))) * 180) / Math.PI,
    lng: (x / size) * 360 - 180,
  };
}
