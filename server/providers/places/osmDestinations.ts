/**
 * Destinations to choose from while somebody types. Two sources list them: the city table of
 * Open-Meteo, which knows how many people live in a town, and the map through Photon, which also has
 * regions, lakes and parks, and puts first what is best known. Together they tell what is meant:
 * "Bali" is the island and not a suburb of Kolkata, "Lake Como" the lake and not a town in New Jersey.
 */
import type { AutocompleteSuggestion } from '../../../shared/api.ts';
import { haversineMeters } from '../../../shared/engine/geo.ts';
import { anySignal } from '../../lib/abort.ts';
import { toAppError } from '../../lib/errors.ts';
import type { PlaceAutocomplete } from '../../types.ts';
import { isAbortError } from './common.ts';
import { normalizeName } from './nameMatch.ts';
import type { BoundingBox, City, OpenData, OsmFeature } from './openServices.ts';
import { describe, photonLanguage } from './osmFeature.ts';
import { countryName } from './proximity.ts';

const SUGGESTIONS = 8;
/** Asked of each source: what one puts first can be far down in the other. */
const FROM_EACH = '20';
/** How long the table waits for the map, whose requests can be queued behind the lookups of a plan. */
const MAP_MS = 2_000;
/** As far as the middle of a town and that of the area around it can be apart. */
const AROUND_METERS = 25_000;
/** Two sources do not agree to the metre on where the middle of a town is. */
const SAME_SPOT_METERS = 3_000;

type Kind = 'country' | 'island' | 'town' | 'area' | 'nature' | 'sight';

/**
 * What people travel to, by its tag on the map, and how much it weighs, as a power of ten: about as
 * much as a town with that many people. The map does not tell how many they are.
 */
const TAGS: Record<string, [Kind, number]> = {
  'place:country': ['country', 6],
  'place:archipelago': ['island', 6],
  'place:island': ['island', 5],
  'place:city': ['town', 5],
  'place:town': ['town', 4],
  'place:municipality': ['town', 4],
  'place:village': ['town', 3],
  'place:state': ['area', 6],
  'place:region': ['area', 6],
  'place:province': ['area', 6],
  'place:county': ['area', 4],
  // many towns and regions are on the map with their borders only
  'boundary:administrative': ['area', 4],
  'boundary:ceremonial': ['area', 5],
  'boundary:national_park': ['nature', 5],
  'boundary:protected_area': ['nature', 4],
  'leisure:nature_reserve': ['nature', 4],
  'water:lake': ['nature', 5],
  'natural:desert': ['nature', 5],
  'natural:mountain_range': ['nature', 5],
  'natural:peninsula': ['nature', 5],
  'natural:volcano': ['nature', 5],
  'natural:bay': ['nature', 4],
  'natural:valley': ['nature', 4],
  'historic:archaeological_site': ['sight', 4],
  'tourism:attraction': ['sight', 4],
  'tourism:theme_park': ['sight', 4],
};
const COUNTRY_SIZE = 6;
/** What the map finds by another name than the one it shows is only good for this many answers. */
const FIRST_FEW = 3;
/** And in the table for towns of this size, as "Moskva" for Moscow. */
const LARGE_SIZE = 5;
/** Where the table does not tell how many people live there, they are few. */
const FEW_PEOPLE = 300;
/** From this size on, a town is the one that the area around it is named after. */
const MAIN_TOWN_SIZE = 4;
/** The table also lists airports, dams and graveyards. */
const IN_TABLE: readonly [RegExp, Kind][] = [
  [/^PCL/, 'country'],
  [/^ISL/, 'island'],
  [/^PPL/, 'town'],
  [/^ADM/, 'area'],
  [/^(LK|MT|PK|RK|VLC|PEN|CAPE|VAL|CNYN|DSRT|RGN)/, 'nature'],
];

const TYPES: Partial<Record<Kind, string>> = { country: 'country', area: 'administrative_area' };

interface Candidate {
  source: 'map' | 'table';
  kind: Kind;
  /** How much it weighs, see `TAGS`. */
  size: number;
  /** Its place in the answer of the map; endlessly far down when only the table has it. */
  rank: number;
  /** As it is compared. */
  name: string;
  /** All of its name was typed. */
  isExact: boolean;
  borders?: BoundingBox;
  location: NonNullable<AutocompleteSuggestion['location']>;
  suggestion: AutocompleteSuggestion;
}

/** Where it is, to tell it from its namesakes. */
function whereabouts(name: string, kind: Kind, region: string | undefined, country: string | undefined) {
  if (kind === 'country') return 'Country';
  return [region, country].filter((part) => part && part !== name).join(', ') || country;
}

function fromTable(city: City, wanted: string): Candidate[] {
  const { admin1, population = 0, feature_code: code = 'PPL' } = city;
  const kind = IN_TABLE.find(([codes]) => codes.test(code))?.[1];
  if (!kind) return [];
  const name = normalizeName(city.name);
  const location = { lat: city.latitude, lng: city.longitude };
  const countryCode = city.country_code?.toUpperCase();
  // the table names no country for territories such as Puerto Rico
  const country = city.country ?? countryName(countryCode);
  return [
    {
      source: 'table',
      kind,
      size: kind === 'country' ? COUNTRY_SIZE : Math.log10(Math.max(FEW_PEOPLE, population)),
      rank: Infinity,
      name,
      isExact: name === wanted,
      location,
      suggestion: {
        provider: 'osm',
        placeId: `osm:geonames/${city.id}`,
        primaryText: city.name,
        secondaryText: whereabouts(city.name, kind, admin1, country),
        types: [TYPES[kind] ?? 'locality'],
        location,
        countryCode,
      },
    },
  ];
}

function fromMap(feature: OsmFeature, rank: number, wanted: string): Candidate[] {
  const { address, location, boundingBox: borders } = feature;
  const known = TAGS[`${feature.tagKey}:${feature.tagValue}`];
  if (!feature.name || !known) return [];
  const [kind, size] = known;
  const name = normalizeName(feature.name);
  const { state, countryCode, country = countryName(countryCode) } = address;
  return [
    {
      source: 'map',
      kind,
      size,
      rank,
      name,
      isExact: name === wanted,
      borders,
      location,
      suggestion: {
        provider: 'osm',
        placeId: `osm:${feature.ref}`,
        primaryText: feature.name,
        secondaryText: whereabouts(feature.name, kind, state, country),
        types: describe(feature)?.types,
        location,
        countryCode,
      },
    },
  ];
}

/** Both sources know places by more names than they show, but they also guess. */
const isLikely = ({ source, name, rank, size }: Candidate, wanted: string) =>
  ` ${name}`.includes(` ${wanted}`) || (source === 'map' ? rank < FIRST_FEW : size >= LARGE_SIZE);

const isNear = (a: Candidate, b: Candidate, meters: number) =>
  haversineMeters(a.location, b.location) <= meters;

function isWithin({ location: { lat, lng } }: Candidate, { borders: box }: Candidate): boolean {
  if (!box || lat < box.south || lat > box.north) return false;
  // across the date line the west is further east
  return box.west <= box.east ? lng >= box.west && lng <= box.east : lng >= box.west || lng <= box.east;
}

/**
 * Many areas are named after a town in them, which is then what people mean: the middle of the province
 * of Mendoza is two hundred kilometres away from Mendoza. So the town takes the place of the area in the
 * answer of the map. The area stays besides it only when it is much larger, as anything else would lead
 * to the same trip. All this unless the whole name of the area was typed.
 */
function townsFirst(candidates: readonly Candidate[]): Candidate[] {
  const found = candidates.map((candidate) => ({ ...candidate }));
  return found.filter((area) => {
    if (area.kind !== 'area') return true;
    const isAround = (town: Candidate) => isNear(area, town, AROUND_METERS);
    const isNamedAfter = (town: Candidate) => ` ${area.name} `.includes(` ${town.name} `);
    const town = found.find(
      (other) =>
        other.kind === 'town' &&
        other.size >= MAIN_TOWN_SIZE &&
        (other.isExact || !area.isExact) &&
        (isAround(other) || (isNamedAfter(other) && isWithin(other, area))),
    );
    if (!town) return true;
    if (isNamedAfter(town)) {
      town.size = Math.max(town.size, area.size);
      town.rank = Math.min(town.rank, area.rank);
      area.rank += 1;
    }
    return !isAround(town) && area.name !== town.name;
  });
}

/** What a name that several share is taken for first: the island and not its port. */
const FIRST_MEANT: Record<Kind, number> = { country: 0, island: 0, town: 1, area: 2, nature: 2, sight: 2 };

const isPartOf = (part: Candidate, whole: Candidate) =>
  (whole.kind === 'country' || whole.kind === 'island') && isWithin(part, whole);

/** Whether they are one place: with one name, or listed by both sources with two spellings. */
function isSame(a: Candidate, b: Candidate): boolean {
  if (a.name === b.name) return isNear(a, b, AROUND_METERS) || isPartOf(a, b) || isPartOf(b, a);
  return a.source !== b.source && a.kind === b.kind && isNear(a, b, SAME_SPOT_METERS);
}

function merge(candidates: readonly Candidate[]): Candidate[] {
  const merged: Candidate[] = [];
  for (const next of candidates) {
    const at = merged.findIndex((known) => isSame(known, next));
    const known = merged[at];
    if (!known) {
      merged.push(next);
      continue;
    }
    const isBetter =
      next.isExact === known.isExact ? FIRST_MEANT[next.kind] < FIRST_MEANT[known.kind] : next.isExact;
    merged[at] = {
      ...(isBetter ? next : known),
      size: Math.max(known.size, next.size),
      rank: Math.min(known.rank, next.rank),
    };
  }
  return merged;
}

/** Two suggestions that read the same leave no choice. */
export function readDifferently(suggestions: AutocompleteSuggestion[]): AutocompleteSuggestion[] {
  const seen = new Set<string>();
  return suggestions.filter((s) => {
    const key = `${s.primaryText}|${s.secondaryText ?? ''}`;
    return seen.has(key) ? false : (seen.add(key), true);
  });
}

export function createDestinationSuggestions(data: OpenData) {
  async function onMap({ near, signal }: PlaceAutocomplete, input: string, language: string) {
    const params = new URLSearchParams({
      q: input,
      limit: FROM_EACH,
      ...photonLanguage(language),
      ...(near && { lat: String(near.lat), lon: String(near.lng) }),
    });
    for (const tag of Object.keys(TAGS)) params.append('osm_tag', tag);
    const patience = anySignal([signal, AbortSignal.timeout(MAP_MS)]);
    try {
      return await data.photonSearch(params, patience, true);
    } catch (err) {
      if (signal?.aborted) throw err;
      return [];
    }
  }

  /** `isShort`: too little for the map, which would guess; the table takes it as a whole name. */
  return async function destinations(
    q: PlaceAutocomplete,
    { input, language, isShort }: { input: string; language: string; isShort: boolean },
  ): Promise<AutocompleteSuggestion[]> {
    // the table knows names only, so what follows a comma is compared here: "Paris, Tex"
    const [name = '', ...areas] = input.split(',').map((part) => part.trim());
    const wanted = normalizeName(name);
    if (!wanted) return [];

    let failure: unknown;
    const inTable = () => {
      const params = new URLSearchParams({ name, count: FROM_EACH, language, format: 'json' });
      return data.cities(params, q.signal).catch((err: unknown): City[] => {
        if (isAbortError(err) || q.signal?.aborted) throw err;
        failure = err;
        return [];
      });
    };
    const [mapped, listed] = await Promise.all([isShort ? [] : onMap(q, input, language), inTable()]);

    const isThere = ({ suggestion: { secondaryText = '', countryCode = '' } }: Candidate) =>
      areas.every((area) =>
        ` ${normalizeName(`${secondaryText} ${countryCode}`)}`.includes(` ${normalizeName(area)}`),
      );
    const candidates = [
      ...mapped.flatMap((feature, rank) => fromMap(feature, rank, wanted)),
      ...listed.flatMap((city) => fromTable(city, wanted)).filter(isThere),
    ].filter((candidate) => isLikely(candidate, wanted));
    const weigh = ({ size, rank, isExact }: Candidate) => size + 2 / (rank + 1) + (isExact ? 1 : 0);
    const found = merge(townsFirst(candidates))
      // a sight can be worth the trip, but is in the way of the towns until its whole name is there
      .filter(({ kind, isExact }) => kind !== 'sight' || isExact)
      .sort((a, b) => weigh(b) - weigh(a));
    if (failure && found.length === 0) throw toAppError(failure);
    return readDifferently(found.map(({ suggestion }) => suggestion)).slice(0, SUGGESTIONS);
  };
}
