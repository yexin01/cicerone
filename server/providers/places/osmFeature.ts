/** What a map feature is, where it is and how well known it is, in our terms. */
import type { LatLng } from '../../../shared/schemas.ts';
import type { OsmFeature } from './openServices.ts';
import { describeTag, isOutdoorTag, tellingTag } from './osmTypes.ts';
import { boxAround, countryName } from './proximity.ts';

/** What a feature is to a traveler, whichever of its tags a map service lists it under. */
export function tagOf({ tagKey, tagValue, tags }: OsmFeature): readonly [string, string] | undefined {
  return tellingTag(tags, tagKey && tagValue ? [tagKey, tagValue] : undefined);
}

export function describe(feature: OsmFeature) {
  const tag = tagOf(feature);
  return tag && describeTag(tag[0], tag[1], feature.tags);
}

/** Whether it is there at any hour, which is seldom said of it. */
export const isOutdoors = (feature: OsmFeature) => isOutdoorTag(tagOf(feature)?.join('=') ?? '');

/** Whether it has one of these tags, given as `key=value`, also where it is listed under another one. */
export const hasTag = ({ tags, tagKey, tagValue }: OsmFeature, wanted: readonly string[]) =>
  wanted.some((tag) => {
    const [key = '', value] = tag.split('=');
    return tags[key] === value || (tagKey === key && tagValue === value);
  });

/** Whether there is an article about it. */
export const isKnown = ({ tags }: OsmFeature) => Boolean(tags.wikidata ?? tags.wikipedia);

/** How well known it is, from 0 to 1. Where the service does not say, by how many languages name it. */
export const fameOf = (feature: OsmFeature): number =>
  feature.importance ?? (isKnown(feature) ? Math.min(0.6, 0.35 + 0.01 * feature.names.length) : 0);

const NUMBER_FIRST = new Set(
  'AU CA FR GB HK IE NZ US AS BL GF GP GU MF MP MQ NC NF PF PM PR RE VI WF YT'.split(' '),
);

export function streetAddress({ address }: OsmFeature): string | undefined {
  const { street, housenumber, countryCode } = address;
  if (!street) return undefined;
  if (!housenumber) return street;
  return NUMBER_FIRST.has(countryCode ?? '') ? `${housenumber} ${street}` : `${street} ${housenumber}`;
}

export function formatAddress(feature: OsmFeature): string | undefined {
  const { postcode, city, country } = feature.address;
  const town = [postcode, city].filter(Boolean).join(' ');
  return [streetAddress(feature), town, country].filter(Boolean).join(', ') || undefined;
}

export const areasOf = ({ address }: OsmFeature) => [
  address.district,
  address.city,
  address.county,
  address.state,
  address.country,
  address.countryCode,
  countryName(address.countryCode),
];

/** Languages the public Photon server can answer in; for the rest it tells the local names. */
const PHOTON_LANGUAGES = new Set(['en', 'de', 'fr']);
export const photonLanguage = (language: string) =>
  PHOTON_LANGUAGES.has(language) ? { lang: language } : undefined;

/** The box around a circle as Photon and Nominatim want it. */
export function viewbox(center: LatLng, radiusMeters: number): string {
  const { west, south, east, north } = boxAround(center, radiusMeters);
  return [west, south, east, north].join(',');
}
