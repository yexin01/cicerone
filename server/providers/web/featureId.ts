/**
 * Where a place is, read from Google's own id for it. A maps link names a place as `0x<A>:0x<B>`:
 * the first half is the S2 cell the place was filed under, which is near it and not its position.
 * Links made by the maps app and Takeout exports carry nothing else that says where the place is.
 */
import type { LatLng } from '../../../shared/schemas.ts';

const LEVELS = 30;
/** Order in which the four quarters of a cell are visited, for each orientation of the curve. */
const QUARTERS = [
  [0, 1, 3, 2],
  [0, 2, 3, 1],
  [3, 2, 0, 1],
  [3, 1, 0, 2],
];
const TURNS = [1, 0, 0, 3];

/** Undoes the quadratic projection S2 uses to give its cells similar sizes. */
function onFace(cells: number): number {
  const s = (cells + 0.5) / 2 ** LEVELS;
  return s >= 0.5 ? (4 * s * s - 1) / 3 : (1 - 4 * (1 - s) ** 2) / 3;
}

/** The middle of the S2 cell with this id (hex, with `0x`); undefined when it is not a cell. */
export function featureLocation(id: string): LatLng | undefined {
  const cell = BigInt(id);
  const face = Number(cell >> 61n);
  if (cell === 0n || face > 5) return undefined;
  let orientation = face & 1;
  let i = 0;
  let j = 0;
  for (let level = 0; level < LEVELS; level++) {
    const position = Number((cell >> BigInt(59 - 2 * level)) & 3n);
    const quarter = QUARTERS[orientation]?.[position] ?? 0;
    i = i * 2 + (quarter >> 1);
    j = j * 2 + (quarter & 1);
    orientation ^= TURNS[position] ?? 0;
  }
  const u = onFace(i);
  const v = onFace(j);
  const faces: [x: number, y: number, z: number][] = [
    [1, u, v],
    [-u, 1, v],
    [-u, -v, 1],
    [-1, -v, -u],
    [v, -1, -u],
    [v, u, -1],
  ];
  const [x, y, z] = faces[face] ?? [0, 0, 0];
  const degrees = (radians: number) => (radians * 180) / Math.PI;
  return { lat: degrees(Math.atan2(z, Math.hypot(x, y))), lng: degrees(Math.atan2(y, x)) };
}
