/**
 * Builds the country data bundled with the server:
 *   server/providers/facts/countries.json     one `CountryFacts` record per country
 *   server/providers/facts/countryNames.json  other names per country, for lookup by name
 *
 * Run `node scripts/build-country-data.ts` (needs raw.githubusercontent.com). `--cache <dir>` keeps
 * the downloads there and reuses them, so a rebuild can be repeated byte for byte and offline. Behind
 * an HTTPS proxy, add `NODE_USE_ENV_PROXY=1`. Review the diff before committing a refresh.
 *
 * Sources and licences (also recorded in the generated files):
 * - mledoze/countries, countries.json, ODbL 1.0 (https://opendatacommons.org/licenses/odbl/1-0/):
 *   codes, names, native names, alternative spellings, capitals, currencies, languages, calling codes.
 *   The generated files are derived databases and stay under ODbL 1.0.
 * - kare90216-ai/world-plugs-and-sockets-dataset, countries.json, MIT: plug types, voltage.
 * - DudychMarian/World-Countries-json, data/{ISO3}.json, MIT: emergency numbers, plug types fallback.
 * - eggert/tz (IANA time zone database), zone.tab, public domain: time zones.
 * - Left-hand traffic: list derived from Wikidata, CC0 (as extracted by jcari-dev/pyworldatlas).
 * The small tables below (primary time zone, currency actually in use, language order, emergency
 * numbers) are hand-checked corrections of those sources.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { format, resolveConfig } from 'prettier';
import { z } from 'zod';
import { mapLimit } from '../server/lib/concurrency.ts';
import type { CountryFacts } from '../server/types.ts';

const RAW = 'https://raw.githubusercontent.com';
const COUNTRIES_URL = `${RAW}/mledoze/countries/master/countries.json`;
const PLUGS_URL = `${RAW}/kare90216-ai/world-plugs-and-sockets-dataset/main/countries.json`;
const DETAIL_URL = (iso3: string) => `${RAW}/DudychMarian/World-Countries-json/main/data/${iso3}.json`;
const ZONES_URL = `${RAW}/eggert/tz/main/zone.tab`;

const OUT_DIR = path.join(import.meta.dirname, '../server/providers/facts');

/** Refuse to write a file that silently lost countries. */
const MIN_COUNTRIES = 249;
const MIN_UN_MEMBERS = 193;

/* ------------------------------------------------------------------ */
/* Hand-checked corrections                                            */
/* ------------------------------------------------------------------ */

const LEFT_HAND_TRAFFIC = new Set(
  (
    'AG AI AU BB BD BM BN BS BT BW CC CK CX CY DM FJ FK GB GD GG GS GY HK ID IE IM IN JE JM JP KE KI KN KY ' +
    'LC LK LS MO MS MT MU MV MW MY MZ NA NF NP NR NU NZ PG PK PN SB SC SG SH SR SZ TC TH TK TL TO TT TV TZ ' +
    'UG VC VG VI WS ZA ZM ZW'
  ).split(' '),
);
/** Uninhabited: there is no traffic to drive in. */
const NO_TRAFFIC = new Set(['AQ', 'BV', 'HM']);

/** Display names that are unambiguous where the source's short name is not. */
const DISPLAY_NAME: Record<string, string> = { CG: 'Republic of the Congo' };

/** The currency a visitor actually pays with, where the source lists several. */
const CURRENCY: Record<string, string> = {
  CK: 'NZD',
  EH: 'MAD',
  FO: 'DKK',
  GG: 'GBP',
  IM: 'GBP',
  JE: 'GBP',
  KI: 'AUD',
  // there are balboa coins, but no notes
  PA: 'USD',
  PS: 'ILS',
  SH: 'GBP',
  TV: 'AUD',
  ZW: 'USD',
};
/** Local issues without an ISO 4217 code; FX services do not know them. */
const NOT_ISO_CURRENCY = new Set(['CKD', 'FOK', 'GGP', 'IMP', 'JEP', 'KID', 'TVD']);

/** Calling codes where "root plus only suffix" (or just the root) would be wrong. */
const CALLING_CODE: Record<string, string> = { EH: '+212', SH: '+290', VA: '+39' };

/** Most spoken first. Listed names lead; the source's other languages follow. */
const LANGUAGE_ORDER: Record<string, string[]> = {
  AR: ['Spanish'],
  AW: ['Papiamento'],
  BE: ['Dutch', 'French', 'German'],
  BI: ['Kirundi'],
  BO: ['Spanish'],
  BW: ['Tswana'],
  BY: ['Russian'],
  CF: ['Sango'],
  CH: ['German', 'French', 'Italian', 'Romansh'],
  CM: ['French'],
  CW: ['Papiamento'],
  ER: ['Tigrinya'],
  GQ: ['Spanish'],
  GW: ['Upper Guinea Creole'],
  HK: ['Chinese'],
  HT: ['Haitian Creole'],
  IL: ['Hebrew', 'Arabic'],
  IN: ['Hindi', 'English'],
  KE: ['Swahili'],
  KI: ['Gilbertese'],
  KM: ['Comorian'],
  LS: ['Sotho'],
  LU: ['Luxembourgish', 'French', 'German'],
  MG: ['Malagasy'],
  MH: ['Marshallese'],
  MO: ['Chinese'],
  MT: ['Maltese'],
  MU: ['Mauritian Creole'],
  MW: ['Chewa'],
  MY: ['Malay'],
  NA: ['English', 'Afrikaans'],
  NO: ['Norwegian'],
  PE: ['Spanish'],
  PG: ['Tok Pisin'],
  PH: ['Filipino'],
  PK: ['Urdu'],
  PR: ['Spanish'],
  PY: ['Spanish'],
  RW: ['Kinyarwanda'],
  SO: ['Somali'],
  SZ: ['Swazi'],
  TJ: ['Tajik'],
  TM: ['Turkmen'],
  TO: ['Tongan'],
  TV: ['Tuvaluan'],
  TZ: ['Swahili'],
  UZ: ['Uzbek'],
  WS: ['Samoan'],
  ZA: ['Zulu', 'Xhosa', 'Afrikaans', 'English'],
  ZW: ['Shona', 'Northern Ndebele', 'English'],
};
/** Plain names a traveler knows. Two that become the same are listed once. */
const LANGUAGE_RENAME: Record<string, string> = {
  'Austro-Bavarian German': 'German',
  Moldavian: 'Romanian',
  'Norwegian Bokmål': 'Norwegian',
  'Norwegian Nynorsk': 'Norwegian',
  'Persian (Farsi)': 'Persian',
  'Swiss German': 'German',
};

/** The capital's (or main gateway's) zone comes first when a country has several. */
const PRIMARY_ZONE: Record<string, string> = {
  AR: 'America/Argentina/Buenos_Aires',
  AU: 'Australia/Sydney',
  BR: 'America/Sao_Paulo',
  CA: 'America/Toronto',
  CD: 'Africa/Kinshasa',
  CL: 'America/Santiago',
  CN: 'Asia/Shanghai',
  CY: 'Asia/Nicosia',
  DE: 'Europe/Berlin',
  EC: 'America/Guayaquil',
  ES: 'Europe/Madrid',
  FM: 'Pacific/Pohnpei',
  GL: 'America/Nuuk',
  ID: 'Asia/Jakarta',
  KI: 'Pacific/Tarawa',
  KZ: 'Asia/Almaty',
  MH: 'Pacific/Majuro',
  MN: 'Asia/Ulaanbaatar',
  MX: 'America/Mexico_City',
  MY: 'Asia/Kuala_Lumpur',
  NZ: 'Pacific/Auckland',
  PF: 'Pacific/Tahiti',
  PG: 'Pacific/Port_Moresby',
  PS: 'Asia/Hebron',
  PT: 'Europe/Lisbon',
  RU: 'Europe/Moscow',
  UA: 'Europe/Kyiv',
  US: 'America/New_York',
  UZ: 'Asia/Tashkent',
};
const EXTRA_ZONES: Record<string, string[]> = { XK: ['Europe/Belgrade'] };

/** The EU and neighbours where 112 reaches every emergency service (in Norway it is the police). */
const USES_112 = (
  'AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK IS LI ' +
  'AD AX CH FO GF GI GL GP MC ME MF MK MQ RE VA XK YT'
).split(' ');
const NORWAY = '112 (police), 113 (ambulance), 110 (fire)';
/** From a mobile phone, which is what a traveler has; the shorter 19 and 15 need a landline. */
const MOROCCO = '190 (police), 150 (fire, ambulance), 177 (police outside cities)';

/**
 * Checked by hand: the source of the rest was compared with two databases that phones use (the
 * emergency number list of Android and libphonenumber), with the travel advice of governments and
 * with the lists of regulators. The databases copy from each other (all of them send a caller in
 * Dominica to 911, where it is 999), so only the last two settle a doubt. `null` where those
 * contradict each other or say that there is no number: a wrong one costs more time than none.
 */
const EMERGENCY: Record<string, string | null> = {
  ...Object.fromEntries(USES_112.map((code) => [code, '112'])),
  AE: '999 (police), 998 (ambulance), 997 (fire)',
  AF: '119 (police), 102 (ambulance), 112 (fire)',
  AL: '129 (police), 127 (ambulance), 128 (fire)',
  AO: '111, 112 (ambulance), 115 (fire)',
  AR: '911 or 101 (police), 107 (ambulance), 100 (fire)',
  AU: '000',
  AW: '100 (police), 911 (fire, ambulance)',
  BI: '112',
  BJ: '117 (police), 112 (ambulance), 118 (fire)',
  BR: '190 (police), 192 (ambulance), 193 (fire)',
  CA: '911',
  CD: null,
  CF: '117 (police), 118 (fire)',
  CI: '111 or 170 (police), 185 (ambulance), 180 (fire)',
  CK: '999 (police), 998 (ambulance), 996 (fire)',
  CL: '133 (police), 131 (ambulance), 132 (fire)',
  CM: '117 (police), 119 (ambulance), 118 (fire)',
  CN: '110 (police), 120 (ambulance), 119 (fire)',
  CO: '123',
  CR: '911',
  CU: '106 (police), 104 (ambulance), 105 (fire)',
  CW: '911 (police, fire), 912 (ambulance)',
  DJ: '17 (police), 18 (fire, ambulance)',
  DM: '999',
  DO: '911',
  DZ: '17 or 1548 (police), 14 or 1021 (fire, ambulance)',
  EC: '911',
  EG: '122 (police), 123 (ambulance), 180 (fire)',
  EH: MOROCCO,
  ET: '991 or 911 (police), 907 (ambulance), 939 (fire)',
  GA: '177 (police), 18 (fire)',
  GB: '999',
  GD: '911, 434 (ambulance)',
  GE: '112',
  GN: '117 (police), 18 (fire)',
  GS: null,
  GT: '110 (police), 122 or 123 (fire, ambulance)',
  GW: '117 (police), 119 (ambulance), 118 (fire)',
  HK: '999',
  ID: '110 (police), 118 or 119 (ambulance), 113 (fire)',
  IL: '100 (police), 101 (ambulance), 102 (fire)',
  IN: '112',
  IQ: '911 or 104 (police), 122 (ambulance), 115 (fire)',
  JO: '911',
  JP: '110 (police), 119 (fire, ambulance)',
  KE: '999',
  KH: '117 (police), 119 (ambulance), 118 (fire)',
  KI: '192 or 992 (police), 994 (ambulance), 193 or 993 (fire)',
  KN: '911 (police, ambulance), 333 (fire)',
  KP: null,
  KR: '112 (police), 119 (fire, ambulance)',
  LA: '1191 (police), 1195 or 1623 (ambulance), 1190 (fire)',
  LK: '119 (police), 1990 (ambulance), 110 (fire)',
  LR: '911 (police)',
  LS: '112',
  LY: null,
  MA: MOROCCO,
  MG: '117 (police, ambulance), 118 (fire)',
  MH: '625-8666 (police)',
  MN: '102 (police), 103 (ambulance), 101 (fire)',
  MO: '999',
  MR: '117 (police), 101 (ambulance), 118 (fire)',
  MU: '999 (police), 114 (ambulance), 115 (fire)',
  MV: '119 (police), 102 (ambulance), 118 (fire)',
  MX: '911',
  MY: '999',
  MZ: '119 or 112 (police), 117 (ambulance), 198 (fire)',
  NA: '10111 (police), 112 (from mobiles)',
  NC: '17 (police), 15 (ambulance), 18 (fire)',
  NF: '000',
  NO: NORWAY,
  NP: '100 (police), 102 (ambulance), 101 (fire)',
  NR: '110 (police), 111 (ambulance), 112 (fire)',
  NZ: '111',
  PA: '911, 104 (police), 103 (fire)',
  PE: '105 (police), 106 (ambulance), 116 (fire)',
  PG: '112 (police), 111 (ambulance), 110 (fire)',
  PH: '911',
  PK: '15 (police), 1122 or 115 (ambulance), 1122 or 16 (fire)',
  PM: '17 (police), 15 (ambulance), 18 (fire)',
  QA: '999',
  // 112 is promised there, but was still not answered for all services in 2026.
  RS: '192 (police), 194 (ambulance), 193 (fire)',
  RU: '112',
  RW: '112 (police), 912 (ambulance)',
  SA: '911',
  SB: '999 (police), 111 (ambulance), 988 (fire)',
  SD: '999 (police), 333 (ambulance), 777 (fire)',
  SG: '999 (police), 995 (fire, ambulance)',
  SJ: NORWAY,
  SL: null,
  SM: '112 or 113 (police), 118 (ambulance), 115 (fire)',
  SN: '17 (police), 1515 (ambulance), 18 (fire)',
  SO: '888 (police), 999 (ambulance), 555 (fire)',
  SR: '115 (police), 113 (ambulance), 110 (fire)',
  SS: '777 (police)',
  SZ: '999 (police), 977 (ambulance), 933 (fire)',
  TD: '17 (police), 18 (fire, ambulance)',
  TF: null,
  TG: '117 (police), 8200 (ambulance), 118 (fire)',
  TH: '191 (police), 1669 (ambulance), 199 (fire)',
  TJ: '102 (police), 103 (ambulance), 101 (fire)',
  TL: '112 (police), 110 (ambulance), 115 (fire)',
  TM: '002 (police), 003 (ambulance), 001 (fire)',
  TN: '197 (police), 190 (ambulance), 198 (fire)',
  TR: '112',
  TW: '110 (police), 119 (fire, ambulance)',
  TZ: '112',
  // The older numbers work everywhere, 112 region by region.
  UA: '102 (police), 103 (ambulance), 101 (fire)',
  US: '911',
  UY: '911',
  VN: '113 (police), 115 (ambulance), 114 (fire)',
  VU: '111 (police), 112 or 115 (ambulance), 113 (fire)',
  WF: '17 (police), 15 (ambulance), 18 (fire)',
  YE: '199 or 194 (police), 191 (fire, ambulance)',
  ZA: '10111 (police), 10177 (ambulance), 112 (from mobiles)',
  ZM: '999 or 991 (police), 992 (ambulance), 993 (fire)',
  ZW: '999, 112 (from mobiles)',
};

const VOLTAGE: Record<string, string> = {
  BR: '127/220 V',
  XK: '230 V',
  // UN members the sources are silent about
  FM: '120 V',
  KI: '240 V',
  MH: '120 V',
  NR: '240 V',
  PW: '120 V',
  ST: '220 V',
  TO: '240 V',
  TV: '220 V',
};
/** Where the plug sources are silent. */
const PLUGS: Record<string, string[]> = { XK: ['C', 'F'] };

/* ------------------------------------------------------------------ */
/* Source shapes (only what is read)                                   */
/* ------------------------------------------------------------------ */

/** The source writes an empty array where a country has no currency or language. */
const recordOrEmpty = <T extends z.ZodType>(value: T) =>
  z.union([z.record(z.string(), value), z.array(z.never()).length(0)]).optional();

const SourceCountries = z.array(
  z.object({
    cca2: z.string().regex(/^[A-Z]{2}$/),
    cca3: z.string().regex(/^[A-Z]{3}$/),
    unMember: z.boolean(),
    name: z.object({
      common: z.string().min(1),
      official: z.string().min(1),
      native: recordOrEmpty(z.object({ common: z.string(), official: z.string() })),
    }),
    altSpellings: z.array(z.string()).default([]),
    capital: z.array(z.string()).default([]),
    currencies: recordOrEmpty(z.object({ name: z.string(), symbol: z.string().optional() })),
    languages: recordOrEmpty(z.string()),
    idd: z.object({ root: z.string().optional(), suffixes: z.array(z.string()).optional() }).optional(),
  }),
);
type SourceCountry = z.infer<typeof SourceCountries>[number];

const SourcePlugs = z.array(
  z.object({ code: z.string(), voltage: z.string().optional(), plugs: z.array(z.string()).default([]) }),
);

const SourceDetail = z.object({
  plug_types: z.array(z.string()).default([]),
  emergency: z.array(z.object({ title: z.string(), number: z.string() })).default([]),
});
type SourceDetail = z.infer<typeof SourceDetail>;

/* ------------------------------------------------------------------ */
/* Download                                                            */
/* ------------------------------------------------------------------ */

const cacheDir = (() => {
  const at = process.argv.indexOf('--cache');
  const dir = at >= 0 ? process.argv[at + 1] : undefined;
  if (at >= 0 && !dir) throw new Error('--cache needs a directory');
  return dir ? path.resolve(dir) : undefined;
})();

/** Text of a source file, or `null` when the source has no such file. Anything else is fatal. */
async function download(url: string, cacheName: string): Promise<string | null> {
  const cached = cacheDir ? path.join(cacheDir, cacheName) : undefined;
  if (cached) {
    const text = await readFile(cached, 'utf8').catch(() => undefined);
    if (text !== undefined) return text;
  }
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const text = await res.text();
  if (cached) await writeFile(cached, text);
  return text;
}

async function required(url: string, cacheName: string): Promise<string> {
  const text = await download(url, cacheName);
  if (text === null) throw new Error(`${url} does not exist`);
  return text;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/* ------------------------------------------------------------------ */
/* Derivation                                                          */
/* ------------------------------------------------------------------ */

const PHONE = /^\d(?:[\d -]{0,13}\d)?$/;

/** One dialable number when the source lists a general one, else the numbers per service. */
function emergencyFrom(detail: SourceDetail | undefined): string | undefined {
  const entries = (detail?.emergency ?? [])
    .map(({ title, number }) => ({ title: title.toLowerCase(), number: number.trim() }))
    .filter((e) => PHONE.test(e.number) && !/non-emergency|secondary|mobile|standard/.test(e.title));

  const general = entries.find((e) =>
    /general|all services|universal|emergency services|call cent|police\s*\/\s*(fire|emergency)|^emergency$/.test(
      e.title,
    ),
  );
  if (general) return general.number;

  const by = (service: RegExp) =>
    entries.find((e) => service.test(e.title) && !/tourist|traffic|judiciary/.test(e.title))?.number;
  const police = by(/police/);
  const ambulance = by(/ambulance|medical/);
  const fire = by(/fire/);
  if (!police && !ambulance) return undefined;
  if (police && police === ambulance && (fire ?? police) === police) return police;

  const parts: string[] = [];
  if (police) parts.push(`${police} (police)`);
  if (ambulance && ambulance === fire) parts.push(`${ambulance} (fire, ambulance)`);
  else {
    if (ambulance) parts.push(`${ambulance} (ambulance)`);
    if (fire) parts.push(`${fire} (fire)`);
  }
  return parts.join(', ');
}

function plugLetters(letters: string[]): string[] | undefined {
  const clean = [...new Set(letters.filter((l) => /^[A-O]$/.test(l)))].sort();
  return clean.length > 0 ? clean : undefined;
}

function callingCode(country: SourceCountry): string | undefined {
  const root = country.idd?.root;
  if (!root) return undefined;
  const suffixes = country.idd?.suffixes ?? [];
  // several suffixes are area codes (+1, +7): the root alone is the country's code
  return suffixes.length === 1 ? `${root}${suffixes[0]}` : root;
}

function currency(
  country: SourceCountry,
  all: Map<string, { name: string; symbol?: string }>,
): Pick<CountryFacts, 'currencyCode' | 'currencyName' | 'currencySymbol'> {
  const listed = Array.isArray(country.currencies) ? [] : Object.keys(country.currencies ?? {});
  const code = CURRENCY[country.cca2] ?? listed.find((c) => !NOT_ISO_CURRENCY.has(c));
  if (!code) return {};
  const info = (Array.isArray(country.currencies) ? undefined : country.currencies?.[code]) ?? all.get(code);
  if (!info) throw new Error(`no name for currency ${code} of ${country.cca2}`);
  return {
    currencyCode: code,
    currencyName: info.name.charAt(0).toUpperCase() + info.name.slice(1),
    currencySymbol: info.symbol,
  };
}

function languages(country: SourceCountry): string[] {
  const listed = Array.isArray(country.languages) ? [] : Object.values(country.languages ?? {});
  const names = listed.map((name) => LANGUAGE_RENAME[name] ?? name);
  const first = LANGUAGE_ORDER[country.cca2] ?? [];
  return [...new Set([...first, ...names])];
}

function zonesByCountry(zoneTab: string): Map<string, string[]> {
  const zones = new Map<string, string[]>(Object.entries(EXTRA_ZONES));
  for (const line of zoneTab.split('\n')) {
    if (line.startsWith('#')) continue;
    const [code, , zone] = line.split('\t');
    if (!code || !zone) continue;
    zones.set(code, [...(zones.get(code) ?? []), zone.trim()]);
  }
  for (const [code, primary] of Object.entries(PRIMARY_ZONE)) {
    const list = zones.get(code);
    if (!list?.includes(primary)) throw new Error(`${primary} is not a time zone of ${code}`);
    zones.set(code, [primary, ...list.filter((zone) => zone !== primary)]);
  }
  return zones;
}

/** `[formal English, native, alternative spellings]`, without what the display name already covers. */
function otherNames(country: SourceCountry, displayName: string): [string[], string[], string[]] {
  const native = Array.isArray(country.name.native) ? [] : Object.values(country.name.native ?? {});
  const formal = [country.name.common, country.name.official];
  const seen = new Set([displayName]);
  const tier = (names: string[]) =>
    names.filter((name) => {
      // two-letter Latin spellings are ISO codes, which `country(code)` already serves ("日本" stays)
      if (/^[A-Za-z]{0,2}$/.test(name) || seen.has(name)) return false;
      seen.add(name);
      return true;
    });
  return [tier(formal), tier(native.flatMap((n) => [n.common, n.official])), tier(country.altSpellings)];
}

/* ------------------------------------------------------------------ */
/* Build                                                               */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  if (cacheDir) await mkdir(cacheDir, { recursive: true });

  const [countriesText, plugsText, zonesText] = await Promise.all([
    required(COUNTRIES_URL, 'countries.json'),
    required(PLUGS_URL, 'plugs.json'),
    required(ZONES_URL, 'zone.tab'),
  ]);
  const source = SourceCountries.parse(JSON.parse(countriesText)).sort((a, b) => (a.cca2 < b.cca2 ? -1 : 1));
  const plugs = new Map(SourcePlugs.parse(JSON.parse(plugsText)).map((p) => [p.code, p]));
  const zones = zonesByCountry(zonesText);

  const detailTexts = await mapLimit(source, 6, (c) => download(DETAIL_URL(c.cca3), `detail-${c.cca3}.json`));
  const details = new Map(
    source.flatMap((c, i) => {
      const text = detailTexts[i];
      return text ? [[c.cca2, SourceDetail.parse(JSON.parse(text))] as const] : [];
    }),
  );

  const currencies = new Map<string, { name: string; symbol?: string }>();
  for (const c of source) {
    if (Array.isArray(c.currencies)) continue;
    for (const [code, info] of Object.entries(c.currencies ?? {})) {
      if (!currencies.has(code)) currencies.set(code, info);
    }
  }

  const records: CountryFacts[] = [];
  const names: Record<string, [string[], string[], string[]]> = {};
  for (const country of source) {
    const code = country.cca2;
    const plug = plugs.get(code);
    const detail = details.get(code);
    const name = DISPLAY_NAME[code] ?? country.name.common;
    const voltage = plug?.voltage?.match(/^(\d{3})\s*V$/)?.[1];
    // the order of the keys is the order in the file
    records.push({
      code,
      name,
      capital: country.capital[0] || undefined,
      ...currency(country, currencies),
      languages: languages(country),
      drivingSide: NO_TRAFFIC.has(code) ? undefined : LEFT_HAND_TRAFFIC.has(code) ? 'left' : 'right',
      plugTypes: plugLetters(PLUGS[code] ?? plug?.plugs ?? []) ?? plugLetters(detail?.plug_types ?? []),
      voltage: VOLTAGE[code] ?? (voltage ? `${voltage} V` : undefined),
      emergencyNumber: code in EMERGENCY ? (EMERGENCY[code] ?? undefined) : emergencyFrom(detail),
      callingCode: CALLING_CODE[code] ?? callingCode(country),
      timeZones: zones.get(code),
    });
    names[code] = otherNames(country, name);
  }

  check(records, source);

  const notice = {
    notice:
      'Generated by scripts/build-country-data.ts; do not edit by hand. Derived database, licensed under ' +
      'the Open Database License 1.0 (ODbL 1.0, https://opendatacommons.org/licenses/odbl/1-0/).',
    sources: [
      `mledoze/countries (ODbL 1.0) https://github.com/mledoze/countries sha256:${sha256(countriesText)}`,
      `kare90216-ai/world-plugs-and-sockets-dataset (MIT) Copyright (c) 2026 kare90216-ai sha256:${sha256(plugsText)}`,
      `DudychMarian/World-Countries-json (MIT) Copyright (c) 2024 DudychMarian sha256:${sha256(detailTexts.join('\n'))}`,
      `eggert/tz zone.tab (public domain) sha256:${sha256(zonesText)}`,
      'Left-hand traffic list derived from Wikidata (CC0)',
    ],
    mitPermissionNotice: MIT_PERMISSION_NOTICE,
  };
  await writeJson('countries.json', { ...notice, countries: records });
  await writeJson('countryNames.json', { ...notice, names });
  report(records);
}

/** The MIT licence asks for this to travel with copies of the data. */
const MIT_PERMISSION_NOTICE = [
  'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and',
  'associated documentation files (the "Software"), to deal in the Software without restriction,',
  'including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense,',
  'and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so,',
  'subject to the following conditions: The above copyright notice and this permission notice shall be',
  'included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS",',
  'WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF',
  'MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR',
  'COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF',
  'CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER',
  'DEALINGS IN THE SOFTWARE.',
].join(' ');

/** Formatted the way the repository's format check wants it, so a rebuild needs no second step. */
async function writeJson(name: string, value: unknown): Promise<void> {
  const file = path.join(OUT_DIR, name);
  const options = await resolveConfig(file);
  await writeFile(file, await format(JSON.stringify(value, null, 2), { ...options, filepath: file }));
}

function check(records: CountryFacts[], source: SourceCountry[]): void {
  const unMembers = source.filter((c) => c.unMember).map((c) => c.cca2);
  if (records.length < MIN_COUNTRIES) throw new Error(`only ${records.length} countries`);
  if (unMembers.length < MIN_UN_MEMBERS) throw new Error(`only ${unMembers.length} UN members`);
  if (new Set(records.map((r) => r.code)).size !== records.length) throw new Error('duplicate country code');
  const needed = ['capital', 'currencyCode', 'drivingSide', 'plugTypes', 'voltage', 'timeZones'] as const;
  for (const record of records.filter((r) => unMembers.includes(r.code))) {
    const missing = needed.filter((field) => record[field] === undefined);
    if (missing.length > 0) throw new Error(`${record.code} lacks ${missing.join(', ')}`);
  }
}

function report(records: CountryFacts[]): void {
  const without = (field: keyof CountryFacts) => records.filter((r) => r[field] === undefined).length;
  process.stdout.write(
    `wrote ${records.length} countries to ${OUT_DIR}\n` +
      `without voltage: ${without('voltage')}, plug types: ${without('plugTypes')}, ` +
      `emergency number: ${without('emergencyNumber')}, currency: ${without('currencyCode')}\n`,
  );
}

await main();
