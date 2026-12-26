import { describe, expect, it } from 'vitest';
import { timeZoneAt } from '../places/timeZone.ts';
import data from './countries.json' with { type: 'json' };
import { inNorthernCyprus, ownCountryCode } from './territories.ts';

/** Where OpenStreetMap says `parent`, and whose emergency number, money and road rules really hold. */
const PLACES: [place: string, parent: string, lat: number, lng: number, own: string][] = [
  ['Central, Hong Kong', 'CN', 22.281, 114.158, 'HK'],
  ['Lantau Island', 'CN', 22.267, 113.942, 'HK'],
  ['Tai O', 'CN', 22.253, 113.862, 'HK'],
  ['Hong Kong airport', 'CN', 22.308, 113.918, 'HK'],
  ['Tin Shui Wai', 'CN', 22.46, 114.0, 'HK'],
  ['Sheung Shui', 'CN', 22.502, 114.128, 'HK'],
  ['Sai Kung', 'CN', 22.383, 114.271, 'HK'],
  ['Shenzhen', 'CN', 22.5455, 114.0683, 'CN'],
  ['Luohu, Shenzhen', 'CN', 22.5431, 114.1297, 'CN'],
  ['Luohu port, Shenzhen', 'CN', 22.5325, 114.1136, 'CN'],
  ['Futian port, Shenzhen', 'CN', 22.5155, 114.056, 'CN'],
  ['Shekou, Shenzhen', 'CN', 22.485, 113.915, 'CN'],
  ['Yantian, Shenzhen', 'CN', 22.557, 114.24, 'CN'],
  ['Dapeng, Shenzhen', 'CN', 22.55, 114.5, 'CN'],
  ['Senado Square, Macau', 'CN', 22.1937, 113.54, 'MO'],
  ['Cotai', 'CN', 22.147, 113.56, 'MO'],
  ['Coloane', 'CN', 22.117, 113.551, 'MO'],
  ['Zhuhai', 'CN', 22.277, 113.568, 'CN'],
  ['Gongbei, Zhuhai', 'CN', 22.225, 113.55, 'CN'],
  ['Chimelong, Hengqin', 'CN', 22.0995, 113.5333, 'CN'],
  ['Shanghai', 'CN', 31.23, 121.47, 'CN'],
  ['San Juan', 'US', 18.466, -66.106, 'PR'],
  ['Culebra', 'US', 18.303, -65.301, 'PR'],
  ['Vieques', 'US', 18.12, -65.44, 'PR'],
  ['Charlotte Amalie', 'US', 18.342, -64.93, 'VI'],
  ['St. Croix', 'US', 17.73, -64.73, 'VI'],
  ['Hagåtña', 'US', 13.475, 144.75, 'GU'],
  ['Saipan', 'US', 15.19, 145.75, 'MP'],
  ['Pago Pago', 'US', -14.28, -170.7, 'AS'],
  ['Honolulu', 'US', 21.31, -157.86, 'US'],
  ['Key West', 'US', 24.56, -81.78, 'US'],
  ['Papeete', 'FR', -17.54, -149.57, 'PF'],
  ['Bora Bora', 'FR', -16.5, -151.74, 'PF'],
  ['Nouméa', 'FR', -22.27, 166.44, 'NC'],
  ['Saint-Denis, Réunion', 'FR', -20.88, 55.45, 'RE'],
  ['Les Saintes', 'FR', 15.87, -61.58, 'GP'],
  ['Pointe-à-Pitre', 'FR', 16.24, -61.53, 'GP'],
  ['Fort-de-France', 'FR', 14.6, -61.07, 'MQ'],
  ['Cayenne', 'FR', 4.93, -52.33, 'GF'],
  ['Mamoudzou', 'FR', -12.78, 45.23, 'YT'],
  ['Saint-Pierre', 'FR', 46.78, -56.18, 'PM'],
  ['Gustavia', 'FR', 17.896, -62.85, 'BL'],
  ['Marigot', 'FR', 18.067, -63.082, 'MF'],
  ['Mata Utu', 'FR', -13.28, -176.17, 'WF'],
  ['Ajaccio', 'FR', 41.92, 8.74, 'FR'],
  ['Brest', 'FR', 48.39, -4.49, 'FR'],
  ['Oranjestad, Aruba', 'NL', 12.52, -70.03, 'AW'],
  ['Willemstad', 'NL', 12.11, -68.93, 'CW'],
  ['Kralendijk', 'NL', 12.15, -68.27, 'BQ'],
  ['Saba', 'NL', 17.63, -63.24, 'BQ'],
  ['Oranjestad, Sint Eustatius', 'NL', 17.48, -62.98, 'BQ'],
  ['Philipsburg', 'NL', 18.026, -63.045, 'SX'],
  ['Texel', 'NL', 53.06, 4.8, 'NL'],
  ['Mariehamn', 'FI', 60.1, 19.94, 'AX'],
  ['Korppoo, Turku archipelago', 'FI', 60.16, 21.55, 'FI'],
  ['Longyearbyen', 'NO', 78.22, 15.64, 'SJ'],
  ['North Cape', 'NO', 71.17, 25.78, 'NO'],
  ['Christmas Island', 'AU', -10.42, 105.68, 'CX'],
  ['Norfolk Island', 'AU', -29.03, 167.95, 'NF'],
  ['Hobart', 'AU', -42.88, 147.33, 'AU'],
];

describe('ownCountryCode', () => {
  it.each(PLACES)('%s, in %s on the map', (_, parent, lat, lng, own) => {
    expect(ownCountryCode(parent.toLowerCase(), { lat, lng })).toBe(own);
  });

  it('only ever answers with a code the country data knows', () => {
    const known = new Set(data.countries.map((c) => c.code));
    expect(PLACES.filter(([, , , , own]) => !known.has(own))).toEqual([]);
  });

  it('leaves everything else as it is', () => {
    expect(ownCountryCode('IT', { lat: 22.28, lng: 114.158 })).toBe('IT');
    expect(ownCountryCode('HK', { lat: 22.28, lng: 114.158 })).toBe('HK');
    expect(ownCountryCode('constructor', { lat: 0, lng: 0 })).toBe('CONSTRUCTOR');
    expect(ownCountryCode('', { lat: 0, lng: 0 })).toBeUndefined();
    expect(ownCountryCode(undefined, { lat: 0, lng: 0 })).toBeUndefined();
  });
});

describe('inNorthernCyprus', () => {
  const at = (lat: number, lng: number) => inNorthernCyprus(timeZoneAt({ lat, lng }), { lat, lng });

  it.each([
    ['Kyrenia', 35.3364, 33.3182],
    ['Famagusta', 35.1249, 33.9414],
    ['Morphou', 35.1981, 32.9936],
    ['north Nicosia', 35.1856, 33.3636],
    ['Trikomo', 35.2853, 33.8919],
    ['Rizokarpaso', 35.6, 34.38],
  ])('%s is', (_, lat, lng) => {
    expect(at(lat, lng)).toBe(true);
  });

  it.each([
    ['Nicosia', 35.1753, 33.3642],
    ['Ledra Street', 35.1735, 33.3617],
    ['Larnaca', 34.9229, 33.6233],
    ['Limassol', 34.6841, 33.0379],
    ['Paphos', 34.7768, 32.4245],
    ['Ayia Napa', 34.9891, 34.0014],
    ['Protaras', 35.0125, 34.0583],
    ['Deryneia', 35.0622, 33.9558],
    ['Athienou', 35.0611, 33.5431],
    ['Kato Pyrgos', 35.18, 32.683],
    ['Troodos', 34.92, 32.88],
  ])('%s is not', (_, lat, lng) => {
    expect(at(lat, lng)).toBe(false);
  });
});
