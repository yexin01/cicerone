/**
 * Places whose facts are not those of the state the map files them under.
 *
 * OpenStreetMap, and with it Photon and Nominatim, gives many territories the code of the state they
 * belong to: Hong Kong comes back as China, Tahiti as France, Aruba as the Netherlands. Each has an
 * ISO code of its own and its own emergency number, money, sockets or side of the road. (The city
 * table from GeoNames already uses the ISO codes.)
 */
import type { LatLng } from '../../../shared/schemas.ts';
import type { CountryFacts } from '../../types.ts';

/** South, west, north, east. Generous where the parent state is an ocean away. */
type Box = readonly [number, number, number, number];

const TERRITORIES: Record<string, readonly (readonly [code: string, box: Box])[]> = {
  AU: [
    ['CC', [-12.4, 96.6, -11.6, 97.1]],
    ['CX', [-10.7, 105.4, -10.3, 105.9]],
    ['NF', [-29.3, 167.7, -28.8, 168.2]],
  ],
  CN: [
    ['HK', [22.1, 113.82, 22.55, 114.45]],
    // the peninsula, then the islands, which Hengqin on the mainland all but touches
    ['MO', [22.18, 113.528, 22.217, 113.61]],
    ['MO', [22.105, 113.5475, 22.18, 113.61]],
  ],
  FI: [['AX', [59.6, 19.1, 60.6, 21.15]]],
  FR: [
    ['BL', [17.8, -63, 18, -62.7]],
    ['GF', [2, -54.8, 6.1, -51.4]],
    ['GP', [15.75, -61.95, 16.6, -60.9]],
    ['MF', [18, -63.25, 18.2, -62.9]],
    ['MQ', [14.3, -61.35, 15, -60.7]],
    ['NC', [-23.5, 157.5, -17.5, 172.5]],
    ['PF', [-28.5, -155.5, -7, -134]],
    ['PM', [46.6, -56.6, 47.3, -56]],
    ['RE', [-21.5, 55, -20.7, 56]],
    ['WF', [-14.6, -178.4, -13, -175.9]],
    ['YT', [-13.2, 44.9, -12.5, 45.4]],
  ],
  NL: [
    ['AW', [12.3, -70.2, 12.75, -69.8]],
    ['BQ', [11.9, -68.5, 12.45, -68.1]],
    ['BQ', [17.4, -63.4, 17.75, -62.9]],
    ['CW', [11.9, -69.3, 12.5, -68.55]],
    ['SX', [17.95, -63.25, 18.15, -62.9]],
  ],
  NO: [['SJ', [73.5, -10, 81.5, 36]]],
  US: [
    ['AS', [-15, -171.5, -10.8, -167.9]],
    ['GU', [13.1, 144.5, 13.8, 145.1]],
    ['MP', [14, 144.7, 20.8, 146.3]],
    ['PR', [17.7, -68.1, 18.7, -65.15]],
    ['VI', [17.5, -65.15, 18.5, -64.4]],
  ],
};

const inside = ({ lat, lng }: LatLng, [south, west, north, east]: Box) =>
  lat >= south && lat <= north && lng >= west && lng <= east;

/** The Shenzhen river: Luohu and Shekou lie within Hong Kong's box, on the other bank. */
const southOfShenzhen = ({ lat, lng }: LatLng) => lat < 22.46 + 0.318 * (lng - 113.9);

/** The ISO code of the territory a place is in, else the code as it was given. */
export function ownCountryCode(code: string | undefined, location: LatLng): string | undefined {
  const parent = code?.trim().toUpperCase();
  if (!parent || !Object.hasOwn(TERRITORIES, parent)) return parent || undefined;
  const found = TERRITORIES[parent]?.find(([, box]) => inside(location, box))?.[0];
  if (!found || (found === 'HK' && !southOfShenzhen(location))) return parent;
  return found;
}

/**
 * The northern part of Cyprus has a time zone but no country code of its own. Near the line the zone
 * table errs on both sides, so a spot that could be south of it (Nicosia's old town, Athienou) counts
 * as south.
 */
export const inNorthernCyprus = (zone: string | null | undefined, { lat, lng }: LatLng) =>
  zone === 'Asia/Famagusta' && (lat >= 35.176 || lng > 33.85);

/** What differs there from the Republic: money, language and whom to call. */
export const NORTHERN_CYPRUS: Partial<CountryFacts> = {
  name: 'Cyprus (northern part)',
  currencyCode: 'TRY',
  currencyName: 'Turkish lira',
  currencySymbol: '₺',
  languages: ['Turkish'],
  emergencyNumber: '155 (police), 112 (ambulance), 199 (fire)',
  callingCode: '+90',
};
