/** Where the travelers sleep: every day of a plan starts from there. */
import type { Itinerary, LatLng, TripLogistics } from '../../../shared/schemas.ts';
import type { AppDeps } from '../../types.ts';
import { findStay } from '../shared/stay.ts';
import { namesSeveral } from './areas.ts';
import { placeRef, readStay, type Resolver } from './resolve.ts';

type Stay = TripLogistics['accommodation'];

/** The town to look for the stay in: of a trip through several, the first. */
export const townOfStay = ({ destination, days }: Pick<Itinerary, 'destination' | 'days'>): string =>
  (namesSeveral(destination) && days.find((day) => day.city)?.city) || destination;

/**
 * The stay with its position as of now, and without one when nobody can tell. A Google hotel is read
 * again: stored coordinates of Google places expire, and whatever dates a trip dates them too. A stay
 * that was only typed in is looked for by its name and address. The same object when nothing is to do.
 */
export async function locateStay(
  deps: AppDeps,
  resolver: Resolver,
  stay: Stay,
  where: { destination: string; near?: LatLng; signal: AbortSignal },
): Promise<Stay> {
  const { coordinates, ...words } = stay;
  const isGoogle = stay.place?.provider === 'google';
  if (coordinates && !isGoogle) return stay;
  if (isGoogle && deps.places.id === 'google') {
    const position = await readStay(deps, resolver, stay);
    return position ? { ...words, coordinates: position } : words;
  }
  const found = await findStay(deps, stay, where);
  if (!found) return words;
  const { location, place } = found;
  return { ...words, coordinates: location, ...(place ? { place: placeRef(place, stay.name) } : {}) };
}
