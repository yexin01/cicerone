/**
 * Where a stay is that is known only in words, from a booking or typed by hand: the place the map
 * knows by that name in its town, or else its street address, as for a rented flat. No position is
 * better than a wrong one, which would start every day in another part of town.
 */
import { haversineMeters } from '../../../shared/engine/geo.ts';
import type { LatLng, PlaceSummary } from '../../../shared/schemas.ts';
import { GENERIC_STAY } from '../../../shared/share.ts';
import { clip } from '../../lib/prompt.ts';
import {
  isCalled,
  nameSimilarity,
  normalizeName,
  SAME_NAME,
  SAME_PLACE,
} from '../../providers/places/nameMatch.ts';
import { postcodeIn, townIn } from '../../providers/web/mapsLabel.ts';
import type { AppDeps, GeocodeResult } from '../../types.ts';
import { findArea, type Area } from './area.ts';

export interface StayWords {
  /** Holds the address as well when all was typed into one box: "Hotel Aurora, Via Roma 5". */
  name?: string;
  address?: string;
  /** The town, when it is known apart from the address. */
  city?: string;
}

export interface LocatedStay {
  location: LatLng;
  /** Absent when only the address is on the map. */
  place?: PlaceSummary;
}

/** From the door to where the map has the name. */
const SAME_DOOR = 500;
/** This close to its middle an address is in the town, whichever town or district it is filed under. */
const IN_TOWN = 3_000;
/** What a name scores at least against a longer one that has all of its words. */
const SHARES_THE_NAME = 0.4;
/** Asking for one or two results tells the providers a name is being looked up, not a category. */
const NAME_LOOKUP = 2;

const LODGING = /lodging|hotel|hostel|motel|guest_?house|bed_and_breakfast|resort|apartment/i;
const NOT_A_BED =
  /church|worship|mosque|temple|synagogue|museum|gallery|restaurant|caf[eé]|^bar$|food|store|shop|market|^park$|beach|zoo|monument|castle|theat|nightclub|station|airport|highway|^route$/i;

/** A hotel named after a church or a square must not be located at the church or the square. */
const couldBeAStay = ({ types = [] }: PlaceSummary) =>
  types.some((type) => LODGING.test(type)) || !types.some((type) => NOT_A_BED.test(type));

/** What can be a street with its number: "Palazzo Rossi, Via Roma 12, Lucca", "Calle Mayor, 5". */
function streetsIn(text: string, postcode: string | undefined): string[] {
  const parts = text.split(', ').filter((part) => !postcode || !part.includes(postcode));
  const streets = parts.flatMap((part, i) => {
    const next = parts[i + 1] ?? '';
    if (!/\p{L}{3}/u.test(part)) return [];
    if (/\d/.test(part)) return [part];
    return /^(?:n[°º.]? ?)?\d{1,5}(?: ?[-/]? ?\p{L})?$/iu.test(next) ? [`${part} ${next}`] : [];
  });
  return streets.slice(0, 2);
}

function read({ name = '', address = '', city }: StayWords) {
  const tidy = (text: string) => text.trim().replace(/\s*[,;]\s*/g, ', ');
  const own = tidy(address);
  const line = own || tidy(name);
  const [first = '', ...rest] = line.split(', ');
  const postcode = postcodeIn(line);
  return {
    name: own ? tidy(name) : first,
    streets: streetsIn(line, postcode),
    postcode,
    town: city ?? townIn(own || rest.join(', ')),
  };
}

/** The map writes these out, or knows nothing of them. */
const NOT_ON_THE_MAP = new Set(['avda', 'blvd', 'apt', 'unit', 'floor']);

/** Whether a found address is that street and number, in whichever order the country writes them. */
function isStreet(found: string, street: string): boolean {
  const numbers = (text: string): string[] => text.match(/\d+/g) ?? [];
  const words = normalizeName(street)
    .split(' ')
    .filter((word) => word.length >= 3 && !NOT_ON_THE_MAP.has(word))
    // "5th Avenue" is not "Park Avenue"; any other number is that of the house
    .filter((word) => !/\d/.test(word) || /^\d+(?:st|nd|rd|th)$/.test(word));
  // without the town, or "Via Milano 5, Roma" would be in "Via Roma"
  const door = found.split(', ').filter((part) => /\d/.test(part));
  const at = ` ${normalizeName(door.join(' '))}`;
  const asked = numbers(street);
  return (
    words.length > 0 &&
    door.length > 0 &&
    // "Hauptstr." is short for "Hauptstraße"
    words.every((word) => at.includes(` ${word.slice(0, 5)}`)) &&
    numbers(at).every((number) => asked.includes(number))
  );
}

/** The parts of a town share so much of their postcodes: "00187" and "00153", "SW1A" and "SW1W". */
const POSTCODE_AREA = 3;

/**
 * The one door that is meant. A large town has several streets of one name, a region has one in every
 * town: then only the postcode tells them apart.
 */
function theDoor(doors: GeocodeResult[], postcode: string | undefined): LatLng | undefined {
  const key = (code = '') => code.replace(/[\s-]/g, '').toUpperCase();
  const asked = key(postcode);
  const possible = doors.filter(
    ({ postcode: found }) =>
      !asked || !found || key(found).slice(0, POSTCODE_AREA) === asked.slice(0, POSTCODE_AREA),
  );
  const exact = possible.filter(({ postcode: found }) => asked && key(found).startsWith(asked));
  return [possible, exact].flatMap(([first, ...others]) =>
    first && others.every(({ location }) => haversineMeters(first.location, location) <= SAME_DOOR)
      ? [first.location]
      : [],
  )[0];
}

/**
 * `undefined` when neither the name nor the address is found where it should be, or when either fits
 * several places. Costs up to five lookups, one after another: the town, else the destination,
 * two readings of the address, and the name. Never throws: a lookup that fails finds nothing, and
 * when `signal` ends, the search ends with what it has.
 */
export async function findStay(
  { geocoding, places, logger }: Pick<AppDeps, 'geocoding' | 'places' | 'logger'>,
  stay: StayWords,
  { destination, near, signal }: { destination?: string; near?: LatLng; signal: AbortSignal },
): Promise<LocatedStay | undefined> {
  let failed = false;
  async function attempt<T>(lookup: () => Promise<T>): Promise<T | undefined> {
    if (signal.aborted) return undefined;
    try {
      return await lookup();
    } catch (err) {
      failed = true;
      logger.debug('a stay lookup failed', { error: err instanceof Error ? err.name : 'unknown' });
      return undefined;
    }
  }

  const { name: given, streets, postcode, town: said } = read(stay);
  // "Airbnb" or "our apartment" is no name to look for
  const name = GENERIC_STAY.test(given) ? '' : given;
  if (!name && streets.length === 0) return undefined;

  const look = (query: string) => attempt(() => findArea({ geocoding }, query, { near, signal }));
  let town: Area | undefined = said ? await look(said) : undefined;
  // what follows a name may be a remark: "Hotel Aurora, near the station"
  if (!failed && destination && !['city', 'region'].includes(town?.kind ?? '')) {
    town = await look(destination);
  }
  if (!town) return undefined;
  const { has, point, name: townName } = town;

  let door: LatLng | undefined;
  for (const street of streets) {
    const query = clip(`${[street, postcode].filter(Boolean).join(' ')}, ${townName}`, 200);
    const hits = await attempt(() => geocoding.geocode({ query, near: point, limit: 3, signal }));
    // the next town has a street of that name as well
    const inTown = ({ location, displayName }: GeocodeResult) =>
      ` ${normalizeName(displayName)} `.includes(` ${normalizeName(townName)} `) ||
      (point !== undefined && haversineMeters(point, location) <= IN_TOWN);
    const doors = (hits ?? []).filter(
      (hit) => has(hit.location) && inTown(hit) && isStreet(hit.displayName, street),
    );
    door = theDoor(doors, postcode);
    if (door) break;
  }
  const atDoor = door && { location: door };
  if (!name || (door && streets.includes(name))) return atDoor;
  const compared = places.content === 'full';
  const isHotel = isCalled(name, 'lodging');
  // for "my sister's flat" a map that may not tell names answers with any hotel in town
  if (!compared && !isHotel && !door) return undefined;

  // hotels are named after sights and streets, so the maps have to be told that a bed is meant
  const wanted = isHotel ? name : `${name} hotel`;
  const found = await attempt(() =>
    places.searchText({
      query: clip(`${wanted.replaceAll(',', '')}, ${townName}`, 200),
      near: door ?? point,
      radiusMeters: door && SAME_DOOR,
      limit: NAME_LOOKUP,
      signal,
    }),
  );
  // OpenStreetMap results were compared with every name they go by, of which only one comes back
  const least = compared && places.id !== 'osm' ? 0 : SAME_PLACE;
  const alike = ({ name: found, types }: PlaceSummary) =>
    Math.max(...[name, wanted].map((n) => nameSimilarity(n, found, { types, areas: [townName] })));
  const [best, other] = (found ?? [])
    .slice(0, compared ? NAME_LOOKUP : 1)
    .flatMap((place) => {
      const { location } = place;
      if (!location || !has(location) || !couldBeAStay(place)) return [];
      return [{ place, location, score: Math.max(least, compared ? alike(place) : 0) }];
    })
    .sort((a, b) => b.score - a.score);
  if (!best || best.score < SAME_PLACE) return atDoor;
  // "Ibis" in Paris is one of many, and the plan has to do without rather than take the wrong one
  const isOneOfMany =
    other !== undefined &&
    haversineMeters(best.location, other.location) > SAME_DOOR &&
    (best.score < SAME_NAME ? other.score >= SHARES_THE_NAME : other.score === best.score);
  return isOneOfMany ? atDoor : { location: best.location, place: best.place };
}
