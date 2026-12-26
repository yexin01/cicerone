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
/** Two sources do not agree to the metre on where the middle of a town is. */
const SAME_PLACE_METERS = 25_000;

type Kind = 'country' | 'area' | 'town' | 'nature' | 'sight';

/**
 * What people travel to, by its tag on the map, and how much it weighs, as a power of ten: about as
 * much as a town with that many people. The map does not tell how many they are.
 */
const TAGS: Record<string, [Kind, number]> = {
  'place:country': ['country', 6],
  'place:state': ['area', 6],
  'place:region': ['area', 6],
  'place:province': ['area', 6],
  'place:county': ['area', 4],
  'place:city': ['town', 5],
  'place:town': ['town', 4],
  'place:municipality': ['town', 4],
  'place:village': ['town', 3],
  // many towns and regions are on the map with their borders only
  'boundary:administrative': ['area', 4],
  'boundary:ceremonial': ['area', 5],
  'place:archipelago': ['nature', 6],
  'place:island': ['nature', 5],
  'water:lake': ['nature', 5],
  'boundary:national_park': ['nature', 5],
  'boundary:protected_area': ['nature', 5],
  'leisure:nature_reserve': ['nature', 5],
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
/** Where the table does not tell how many people live there, they are few. */
const FEW_PEOPLE = 300;
/** From this size on, a town is the one that the area around it is named after. */
const MAIN_TOWN_SIZE = 4;
/** The table also lists airports, dams and graveyards. */
const IN_TABLE: readonly [RegExp, Kind][] = [
  [/^PCL/, 'country'],
  [/^ADM/, 'area'],
  [/^PPL/, 'town'],
  [/^(ISL|LK|MT|PK|RK|VLC|PEN|CAPE|VAL|CNYN|DSRT|RGN)/, 'nature'],
];

const TYPES: Partial<Record<Kind, string>> = { country: 'country', area: 'administrative_area' };

interface Candidate {
  kind: Kind;
  /** How much it weighs, see `TAGS`. */
  size: number;
  /** Its place in the answer of the map; endlessly far down when only the table has it. */
  rank: number;
  borders?: BoundingBox;
  location: NonNullable<AutocompleteSuggestion['location']>;
  suggestion: AutocompleteSuggestion;
}

/** Where it is, to tell it from its namesakes. */
function whereabouts(name: string, kind: Kind, region: string | undefined, country: string | undefined) {
  if (kind === 'country') return 'Country';
  return [region, country].filter((part) => part && part !== name).join(', ') || country;
}

function fromTable(city: City): Candidate[] {
  const { name, admin1, population = 0, feature_code: code = 'PPL' } = city;
  const kind = IN_TABLE.find(([codes]) => codes.test(code))?.[1];
  if (!kind) return [];
  const location = { lat: city.latitude, lng: city.longitude };
  const countryCode = city.country_code?.toUpperCase();
  // the table names no country for territories such as Puerto Rico
  const country = city.country ?? countryName(countryCode);
  return [
    {
      kind,
      size: kind === 'country' ? COUNTRY_SIZE : Math.log10(Math.max(FEW_PEOPLE, population)),
      rank: Infinity,
      location,
      suggestion: {
        provider: 'osm',
        placeId: `osm:geonames/${city.id}`,
        primaryText: name,
        secondaryText: whereabouts(name, kind, admin1, country),
        types: [TYPES[kind] ?? 'locality'],
        location,
        countryCode,
      },
    },
  ];
}

function fromMap(feature: OsmFeature, rank: number): Candidate[] {
  const { name, address, location, boundingBox: borders } = feature;
  const known = TAGS[`${feature.tagKey}:${feature.tagValue}`];
  if (!name || !known) return [];
  const [kind, size] = known;
  const { state, countryCode, country = countryName(countryCode) } = address;
  return [
    {
      kind,
      size,
      rank,
      borders,
      location,
      suggestion: {
        provider: 'osm',
        placeId: `osm:${feature.ref}`,
        primaryText: name,
        secondaryText: whereabouts(name, kind, state, country),
        types: describe(feature)?.types,
        location,
        countryCode,
      },
    },
  ];
}

const nameOf = ({ suggestion }: Candidate) => normalizeName(suggestion.primaryText);

const isWithin = ({ lat, lng }: Candidate['location'], box: BoundingBox | undefined) =>
  box !== undefined &&
  lat >= box.south &&
  lat <= box.north &&
  // across the date line the west is further east
  (box.west <= box.east ? lng >= box.west && lng <= box.east : lng >= box.west || lng <= box.east);

/** Whether they are the same place, or one lies in the other and shares its name. */
const isSame = (a: Candidate, b: Candidate) =>
  nameOf(a) === nameOf(b) &&
  (haversineMeters(a.location, b.location) <= SAME_PLACE_METERS ||
    isWithin(b.location, a.borders) ||
    isWithin(a.location, b.borders));

/**
 * Every place once. An area named after its main town means the town: the middle of the province of
 * Mendoza is two hundred kilometres away from it.
 */
function merge(candidates: readonly Candidate[]): Candidate[] {
  const merged: Candidate[] = [];
  for (const next of candidates) {
    const at = merged.findIndex((known) => isSame(known, next));
    const known = merged[at];
    if (!known) {
      merged.push(next);
      continue;
    }
    const isMainTown = known.kind === 'area' && next.kind === 'town' && next.size >= MAIN_TOWN_SIZE;
    merged[at] = {
      ...(isMainTown ? next : known),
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
    return (await data.photonSearch(params, patience, true)).flatMap(fromMap);
  }

  async function inTable({ signal }: PlaceAutocomplete, input: string, language: string) {
    // the table knows names only, so what follows a comma is compared here: "Paris, Tex"
    const [name = '', ...areas] = input.split(',').map((part) => part.trim());
    if (!name) return [];
    const params = new URLSearchParams({ name, count: FROM_EACH, language, format: 'json' });
    const found = (await data.cities(params, signal)).flatMap(fromTable);
    const isThere = ({ suggestion: { secondaryText = '', countryCode = '' } }: Candidate) =>
      areas.every((area) =>
        ` ${normalizeName(`${secondaryText} ${countryCode}`)}`.includes(` ${normalizeName(area)}`),
      );
    return found.filter(isThere);
  }

  /** `isShort`: too little for the map, which would guess; the table takes it as a whole name. */
  return async function destinations(
    q: PlaceAutocomplete,
    { input, language, isShort }: { input: string; language: string; isShort: boolean },
  ): Promise<AutocompleteSuggestion[]> {
    let failure: unknown;
    const [mapped, listed] = await Promise.all([
      isShort
        ? []
        : onMap(q, input, language).catch((err: unknown) => {
            if (q.signal?.aborted) throw err;
            return [];
          }),
      inTable(q, input, language).catch((err: unknown) => {
        if (isAbortError(err) || q.signal?.aborted) throw err;
        failure = err;
        return [];
      }),
    ]);
    const wanted = normalizeName(input.split(',')[0] ?? '');
    const isExact = (candidate: Candidate) => nameOf(candidate) === wanted;
    const weigh = (candidate: Candidate) =>
      candidate.size + 2 / (candidate.rank + 1) + (isExact(candidate) ? 1 : 0);
    // a sight can be worth the trip, but is in the way of the towns until its whole name is there
    const found = merge([...mapped, ...listed])
      .filter((candidate) => candidate.kind !== 'sight' || isExact(candidate))
      .map((candidate) => ({ ...candidate, weight: weigh(candidate) }))
      .sort((a, b) => b.weight - a.weight);
    if (failure && found.length === 0) throw toAppError(failure);
    return readDifferently(found.map(({ suggestion }) => suggestion)).slice(0, SUGGESTIONS);
  };
}
