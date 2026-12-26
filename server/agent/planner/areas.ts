/**
 * Where on the map a trip takes place: the destination as the traveler wrote it (a city, a region, a
 * country, or several places at once) and the towns its days are spent in. Places are only accepted
 * around these, so a wrong answer here empties whole days.
 */
import { centroid, haversineMeters } from '../../../shared/engine/index.ts';
import type { DayPlan, Itinerary, LatLng } from '../../../shared/schemas.ts';
import { countryName } from '../../providers/places/proximity.ts';
import type { AppDeps, GeocodeResult } from '../../types.ts';
import { bordersOf } from '../shared/area.ts';
import { attempt, busyClock, stageClock, tolerate, type LookupOptions } from './async.ts';
import type { TripRequest } from './context.ts';
import { CAPS, type Limits } from './limits.ts';
import { cleanName, nameKey, samePlaceName } from './text.ts';

/** What every town has (somewhere to eat, drink or shop) belongs to a day only this close to it. */
export const CITY_RADIUS_METERS = 75_000;
/** The longest trips people make in a day: Rome to Pompeii, Paris to Mont-Saint-Michel. */
export const DAY_TRIP_METERS = 300_000;
/** The middle of anything larger says nothing about where in it a place is. */
const HINT_METERS = 1_000_000;
/** A day may be spent across the border when it is no further from the destination than this. */
const REACH_METERS = 500_000;

export interface Area {
  /** Absent when no point says where to look, as for a whole country. */
  center?: LatLng;
  /** Places further from the centre are not in the area. */
  radiusMeters: number;
  /** The same for somewhere to eat, drink or shop. */
  localMeters?: number;
}

export const cityArea = (center: LatLng): Area => ({
  center,
  radiusMeters: DAY_TRIP_METERS,
  localMeters: CITY_RADIUS_METERS,
});

/** Nothing is known about where places have to be. */
const ANYWHERE: Area = { radiusMeters: Infinity };

export interface Destination {
  /** What to call it: as the traveler wrote it, made specific when they picked a namesake. */
  name: string;
  center?: LatLng;
  area: Area;
  /** Its borders when it is an area and not a town, see `bordersOf`. */
  box?: GeocodeResult['boundingBox'];
  /** The places it names, when it names several. */
  places: { name: string; area: Area }[];
  /** Its days may be spent far apart, so the city of a day says better where to look. */
  wide: boolean;
  /** The country of each place in it, the first one first. */
  countryCodes: string[];
  /** The traveler chose this very place on the map. */
  picked: boolean;
  /**
   * The map knows an area of this name. Otherwise it knows nothing, or only a sight or a shop, and
   * the cities the plan names count for more.
   */
  sure: boolean;
}

/* The geocoder ----------------------------------------------------------------------------------- */

export type FindArea = (query: string, near?: LatLng, limit?: number) => Promise<GeocodeResult[]>;

/** The geocoder for one run. After repeated failures, or too long a time in all, it is left alone. */
export function createAreaFinder(
  deps: AppDeps,
  { limits, signal, languageCode, left = () => Infinity }: LookupOptions,
): FindArea {
  const clock = busyClock(() => limits.geocodeStageMs);
  const asked = new Map<string, Promise<GeocodeResult[]>>();
  let failures = 0;
  const ms = () => Math.min(clock.left(limits.lookupMs), left());
  const ask = async (query: string, near: LatLng | undefined, limit: number) => {
    if (failures >= CAPS.breakerFailures || ms() <= 0 || asked.size > CAPS.areasPerRun) return [];
    const answer = await clock.run(() =>
      attempt((s) => deps.geocoding.geocode({ query, near, limit, languageCode, signal: s }), ms(), signal),
    );
    failures = answer.ok ? 0 : failures + 1;
    return answer.ok ? answer.value : [];
  };
  return (query, near, limit = 1) => {
    const key = [query, near?.lat, near?.lng, limit].join('|');
    const answer = asked.get(key) ?? ask(query, near, limit);
    asked.set(key, answer);
    return answer;
  };
}

const AREA_KINDS = new Set(['city', 'region', 'country']);
const isArea = (found: GeocodeResult) => AREA_KINDS.has(found.kind ?? '');

const near = (a: LatLng, b: LatLng, meters: number) => haversineMeters(a, b) <= meters;

const codesOf = (values: (string | undefined)[]) => [
  ...new Set(
    values.flatMap((value) => {
      const code = value?.trim().toUpperCase();
      return code && /^[A-Z]{2}$/.test(code) ? [code] : [];
    }),
  ),
];

/** Half the diagonal of what the map draws around a place; 0 when it draws nothing. */
const sizeOf = ({ boundingBox: box }: GeocodeResult) =>
  box ? haversineMeters({ lat: box.south, lng: box.west }, { lat: box.north, lng: box.east }) / 2 : 0;

const isWide = (found: GeocodeResult) =>
  sizeOf(found) > 0 ? sizeOf(found) > CITY_RADIUS_METERS : isArea(found) && found.kind !== 'city';

function areaOf(found: GeocodeResult): Area {
  if (!isWide(found)) return cityArea(found.location);
  const radiusMeters = Math.max(DAY_TRIP_METERS, sizeOf(found) * 1.2);
  return found.kind === 'country' || radiusMeters > HINT_METERS
    ? ANYWHERE
    : { center: found.location, radiusMeters };
}

const describe = (found: GeocodeResult | undefined) => cleanName(found?.displayName, 160) || undefined;

/* The destination -------------------------------------------------------------------------------- */

/** What people write between two destinations, in some of the languages that share our alphabet. */
const BETWEEN = /\s*(?:[;:&+/|]|→|->)\s*|\s+(?:[-–—]|and|then|to|und|et|y|e)\s+/i;

/** "Rome and Florence", but also "Bosnia and Herzegovina": only the map can tell those apart. */
export const namesSeveral = (destination: string): boolean => BETWEEN.test(destination);

const partsOf = (text: string, by: RegExp | string) =>
  text
    .split(by)
    .map((part) => cleanName(part, 100))
    .filter(Boolean)
    .slice(0, CAPS.destinations);

type FindPlace = (name: string, near?: LatLng) => Promise<GeocodeResult | undefined>;

/**
 * The best-known place of a name. The city table knows villages by the names of famous lakes and
 * islands, so an encyclopaedia that has a page of that name decides between them.
 */
function placeFinder(
  deps: AppDeps,
  find: FindArea,
  { ms, lang, signal }: { ms: () => number; lang?: string; signal: AbortSignal },
): FindPlace {
  return async (name, around) => {
    const [[found], page] = await Promise.all([
      find(name, around),
      // after a comma comes what tells a place from its namesakes
      name.includes(',') ? null : tolerate((s) => deps.knowledge.summary(name, lang, s), null, ms(), signal),
    ]);
    const known = page?.location;
    const agrees = (place: GeocodeResult) =>
      !known || near(place.location, known, Math.max(DAY_TRIP_METERS, sizeOf(place)));
    if (!known || (found && agrees(found))) return found;
    const [better] = await find(name, known);
    if (better && agrees(better)) return better;
    const place = await tolerate(
      (s) => deps.geocoding.reverse({ location: known, signal: s }),
      null,
      ms(),
      signal,
    );
    return { name, displayName: name, location: known, countryCode: place?.countryCode };
  };
}

/** Finds each of several destinations in one string: "Rome, Florence and Venice", "Paris → London". */
async function findSeveral(text: string, find: FindPlace): Promise<{ name: string; found: GeocodeResult }[]> {
  if (!text.includes(',') && partsOf(text, BETWEEN).length < 2) return [];
  const places: { name: string; found: GeocodeResult }[] = [];
  const add = async (name: string) => {
    const found = await find(name, places[0]?.found.location);
    if (!found || !isArea(found)) return false;
    places.push({ name, found });
    return true;
  };
  for (const part of partsOf(text, BETWEEN)) {
    // "Florence, Italy" is one place, "Rome, Florence" are two
    if ((await add(part)) || !part.includes(',')) continue;
    // two letters are a state or a country, never a stop on the way
    for (const name of partsOf(part, ',').filter((p) => p.length > 2)) await add(name);
  }
  // "Italy: Rome, Venice" says where the cities are and does not add a place
  const around = (country: GeocodeResult) =>
    country.kind === 'country' &&
    places.some(({ found }) => found.kind !== 'country' && found.countryCode === country.countryCode);
  return places
    .filter(({ found }) => !around(found))
    .filter(({ name }, i, all) => all.findIndex((p) => nameKey(p.name) === nameKey(name)) === i)
    .slice(0, CAPS.destinations);
}

function severalPlaces(name: string, found: { name: string; found: GeocodeResult }[]): Destination {
  const places = found.map((place) => ({ name: place.name, area: areaOf(place.found) }));
  const centers = places.flatMap(({ area }) => area.center ?? []);
  const middle = centers.length === places.length ? centroid(centers) : null;
  const reach = middle
    ? Math.max(...places.map(({ area: { center, radiusMeters } }) => distance(middle, center) + radiusMeters))
    : Infinity;
  return {
    name,
    center: found[0]?.found.location,
    area: middle && reach <= HINT_METERS ? { center: middle, radiusMeters: reach } : ANYWHERE,
    places,
    wide: true,
    countryCodes: codesOf(found.map((place) => place.found.countryCode)),
    picked: false,
    sure: true,
  };
}

const distance = (from: LatLng, to: LatLng | undefined) => (to ? haversineMeters(from, to) : 0);

/** `sure` is false for a park, a coast or a shop of that name, and when nothing was found at all. */
function onePlace(name: string, found: GeocodeResult | undefined, sure: boolean): Destination {
  // what lies in no country is a continent or a mountain range
  const placed = found && (sure || found.countryCode) ? found : undefined;
  return {
    name,
    center: placed?.location,
    area: placed ? areaOf(placed) : ANYWHERE,
    box: bordersOf(placed),
    places: [],
    wide: !sure || !placed || isWide(placed),
    countryCodes: codesOf([placed?.countryCode]),
    picked: false,
    sure,
  };
}

/** The same trip when the map turns out to know the wrong place by the name the traveler typed. */
export const unplaced = ({ name }: Destination): Destination => onePlace(name, undefined, false);

export async function locateDestination(
  deps: AppDeps,
  request: TripRequest,
  find: FindArea,
  options: { limits: Limits; signal: AbortSignal; lang?: string },
): Promise<Destination> {
  const { signal, lang, limits } = options;
  // several names are looked up one after another
  const clock = stageClock(limits.geocodeStageMs);
  const ms = () => clock.left(limits.researchMs);
  const { destination: name } = request;
  const { location, countryCode } = request.input.destinationPlace ?? {};

  const country = await tolerate(() => deps.facts.findCountry(name), null, ms(), signal);
  let [code] = codesOf([countryCode]);
  if (location && !code) {
    const at = await tolerate((s) => deps.geocoding.reverse({ location, signal: s }), null, ms(), signal);
    [code] = codesOf([at?.countryCode]);
  }

  // a town may carry the name of a country: Lebanon, Tennessee
  if (country && (!code || code === country.code)) {
    const [found] = await find(name);
    const isIt = found?.countryCode === country.code && (found.kind === 'country' || isNamed(found, name));
    const own = isIt ? found : undefined;
    const cityState = own && sizeOf(own) > 0 && !isWide(own);
    return {
      name,
      center: location ?? own?.location,
      area: cityState ? cityArea(location ?? own.location) : ANYWHERE,
      box: cityState ? bordersOf(own) : undefined,
      places: [],
      wide: !cityState,
      countryCodes: [country.code],
      picked: location !== undefined,
      sure: true,
    };
  }

  if (location) {
    const isIt = (found: GeocodeResult | undefined) =>
      found && near(found.location, location, Math.max(100_000, sizeOf(found))) ? found : undefined;
    const [usual] = await find(name);
    const found = isIt(usual) ?? isIt((await find(name, location))[0]);
    // the bare name means another place, as "Paris" does for the one in Texas
    const inFull = describe(found) ?? [name, countryName(code)].filter(Boolean).join(', ');
    return {
      name: usual && !isIt(usual) ? inFull : name,
      center: location,
      area: found && isWide(found) ? areaOf(found) : cityArea(location),
      box: bordersOf(found),
      places: [],
      wide: found !== undefined && isWide(found),
      countryCodes: codesOf([code ?? found?.countryCode]),
      picked: true,
      sure: true,
    };
  }

  const findPlace = placeFinder(deps, find, { ms, lang, signal });
  const whole = await findPlace(name);
  if (whole && isArea(whole)) return onePlace(name, whole, true);
  const several = await findSeveral(name, findPlace);
  if (several.length > 1) return severalPlaces(name, several);
  // a park or a coast of that name will do, unless the text names an area somewhere else
  const only = several[0]?.found;
  const inside = whole && only && near(whole.location, only.location, areaOf(only).radiusMeters);
  return only && !inside ? onePlace(name, only, true) : onePlace(name, whole, false);
}

const isNamed = (found: GeocodeResult, name: string) => nameKey(found.name) === nameKey(name);

/* The towns -------------------------------------------------------------------------------------- */

/** Where a town of the trip is; `undefined` when the map does not know it, or only somewhere else. */
export type LocateTown = (town: string) => Promise<Area | undefined>;

/** Looks up the towns a trip visits, each one once. */
export function townLocator(
  find: FindArea,
  trip: Pick<Destination, 'name' | 'area' | 'center' | 'places' | 'wide' | 'countryCodes' | 'sure'>,
): LocateTown {
  const { center, countryCodes, sure } = trip;
  const inReach = ({ countryCode, location }: GeocodeResult) =>
    countryCodes.includes(countryCode?.toUpperCase() ?? '') ||
    (center !== undefined && near(center, location, REACH_METERS));
  const country = countryCodes.length === 1 ? countryName(countryCodes[0]) : undefined;
  // the middle of a country is no hint: Manhattan is a town in Kansas, too
  const hint = trip.area.center;

  async function locate(town: string): Promise<Area | undefined> {
    const inCountry = country && `${town}, ${country}`;
    // "Kyoto & Nara" is looked for around Kyoto
    const [first] = partsOf(town, BETWEEN);
    for (const query of new Set(hint ? [town, inCountry, first] : [inCountry, town, first])) {
      if (!query) continue;
      const places = await find(query, hint, 5);
      const found =
        places.find((place) => inReach(place) && (isArea(place) || samePlaceName(place.name, town))) ??
        (sure ? undefined : places.find(isArea));
      // a country is no town to look around in
      if (found && areaOf(found).center) return areaOf(found);
    }
    return undefined;
  }

  const known = new Map<string, Promise<Area | undefined>>();
  const learn = (name: string, area: Area) => {
    // the city of a day in "Paris, France" is called Paris
    for (const key of new Set([nameKey(name), nameKey(name.split(',')[0] ?? '')])) {
      if (key && !known.has(key)) known.set(key, Promise.resolve(area));
    }
  };
  for (const { name, area } of trip.places) learn(name, area);
  if (!trip.wide) learn(trip.name, trip.area);
  else if (nameKey(trip.name)) known.set(nameKey(trip.name), Promise.resolve(trip.area));
  return (town) => {
    const key = nameKey(town);
    const answer = known.get(key) ?? (key ? locate(town) : Promise.resolve(undefined));
    known.set(key, answer);
    return answer;
  };
}

const pointsOf = (day: DayPlan) => day.activities.flatMap((a) => (a.coordinates ? [a.coordinates] : []));

/** The middle of what a day visits; `null` when none of it has a position. */
export const middleOf = (day: DayPlan) => centroid(pointsOf(day));

/** The stop closest to that: the point between two valleys or coasts is up a mountain. */
export function centralStop(day: DayPlan): LatLng | undefined {
  const middle = middleOf(day);
  if (!middle) return undefined;
  const [first] = pointsOf(day)
    .map((point) => ({ point, meters: haversineMeters(middle, point) }))
    .sort((a, b) => a.meters - b.meters);
  return first?.point;
}

/** Where the days of a stored trip are spent, which says less about itself than a request does. */
export function storedAreas(find: FindArea, { destination, center, countryCode }: Itinerary) {
  const area = center ? cityArea(center) : ANYWHERE;
  const locateTown = townLocator(find, {
    // a trip from an older version has no position, so its destination is looked up as well
    name: center ? destination : '',
    center,
    area,
    places: [],
    wide: false,
    countryCodes: codesOf([countryCode]),
    sure: false,
  });
  return {
    locateTown,
    /** Around what the day visits, else in its city, else at the destination. */
    async areaOf(day: DayPlan): Promise<Area> {
      const middle = middleOf(day);
      if (middle) return cityArea(middle);
      return (await locateTown(day.city ?? '')) ?? (await locateTown(destination)) ?? area;
    },
  };
}
