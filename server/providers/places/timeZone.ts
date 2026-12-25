/** IANA zone of a coordinate, from an offline table (approximate near borders). */
import tzLookup from '@photostructure/tz-lookup';
import type { LatLng } from '../../../shared/schemas.ts';

/** `null` only for coordinates that are not on Earth. */
export function timeZoneAt({ lat, lng }: LatLng): string | null {
  try {
    return tzLookup(lat, lng);
  } catch {
    return null;
  }
}
