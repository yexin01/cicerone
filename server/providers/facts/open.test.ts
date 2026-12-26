import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { addDays } from '../../../shared/engine/time.ts';
import { hang, json, testContext, type Call, type Reply } from '../knowledge/testContext.ts';
import data from './countries.json' with { type: 'json' };
import otherNames from './countryNames.json' with { type: 'json' };
import { createOpenFacts } from './open.ts';

const UN_MEMBERS = (
  'AD AE AF AG AL AM AO AR AT AU AZ BA BB BD BE BF BG BH BI BJ BN BO BR BS BT BW BY BZ CA CD CF CG CH CI CL ' +
  'CM CN CO CR CU CV CY CZ DE DJ DK DM DO DZ EC EE EG ER ES ET FI FJ FM FR GA GB GD GE GH GM GN GQ GR GT GW ' +
  'GY HN HR HT HU ID IE IL IN IQ IR IS IT JM JO JP KE KG KH KI KM KN KP KR KW KZ LA LB LC LI LK LR LS LT LU ' +
  'LV LY MA MC MD ME MG MH MK ML MM MN MR MT MU MV MW MX MY MZ NA NE NG NI NL NO NP NR NZ OM PA PE PG PH PK ' +
  'PL PT PW PY QA RO RS RU RW SA SB SC SD SE SG SI SK SL SM SN SO SR SS ST SV SY SZ TD TG TH TJ TL TM TN TO ' +
  'TR TT TV TZ UA UG US UY UZ VC VE VN VU WS YE ZA ZM ZW'
).split(' ');

function provider(reply: (call: Call) => Reply | Promise<Reply> = () => new Error('no network')) {
  const test = testContext(reply);
  return { ...test, facts: createOpenFacts(test.ctx) };
}

const isTimeZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

const Text = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[^<>[\]{}|]*$/);

const Country = z.strictObject({
  code: z.string().regex(/^[A-Z]{2}$/),
  name: Text,
  capital: Text.optional(),
  currencyCode: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  currencyName: Text.optional(),
  currencySymbol: z.string().min(1).max(8).optional(),
  languages: z.array(Text),
  // Antarctica and two uninhabited islands have no traffic
  drivingSide: z.enum(['left', 'right']).optional(),
  plugTypes: z
    .array(z.string().regex(/^[A-O]$/))
    .min(1)
    .optional(),
  voltage: z
    .string()
    .regex(/^\d{2,3}(\/\d{2,3})? V$/)
    .optional(),
  // "112", "17 (police), 15 (ambulance)" or "911 or 101 (police), 100 (fire)"
  emergencyNumber: z
    .string()
    .regex(/^\d[\d-]+( or \d+)?( \([a-z ,]+\))?(, \d[\d-]+( or \d+)? \([a-z ,]+\))*$/)
    .optional(),
  callingCode: z
    .string()
    .regex(/^\+\d[\d-]{0,6}$/)
    .optional(),
  timeZones: z.array(z.string().refine(isTimeZone, 'unknown time zone')).min(1).optional(),
});

describe('bundled country data', () => {
  it('matches the CountryFacts shape, sorted and without duplicates', () => {
    const records = z.array(Country).parse(data.countries);
    const codes = records.map((c) => c.code);

    expect(codes).toEqual([...new Set(codes)].sort());
    expect(records.length).toBeGreaterThanOrEqual(249);
  });

  it('covers every UN member state with the facts a traveler needs', () => {
    expect(new Set(UN_MEMBERS).size).toBe(193);
    const byCode = new Map(data.countries.map((c) => [c.code, c]));
    const incomplete = UN_MEMBERS.filter((code) => {
      const c = byCode.get(code);
      return !(
        c?.capital &&
        c.currencyCode &&
        c.languages.length > 0 &&
        c.plugTypes &&
        c.voltage &&
        c.callingCode &&
        c.timeZones
      );
    });

    expect(incomplete).toEqual([]);
    // governments contradict each other about these, or say that there is no number
    expect(UN_MEMBERS.filter((code) => !byCode.get(code)?.emergencyNumber).sort()).toEqual([
      'CD',
      'KP',
      'LY',
      'SL',
    ]);
  });

  it.each([
    ['AT', ['German']],
    ['CH', ['German', 'French', 'Italian', 'Romansh']],
    ['BE', ['Dutch', 'French', 'German']],
    ['NO', ['Norwegian', 'Sami']],
    ['MD', ['Romanian']],
  ])('names the languages of %s the way a traveler would', (code, languages) => {
    expect(data.countries.find((c) => c.code === code)?.languages).toEqual(languages);
  });

  it('records where it comes from and under which licence', () => {
    for (const file of [data, otherNames]) {
      expect(file.notice).toContain('ODbL 1.0');
      expect(file.sources.join(' ')).toMatch(/mledoze\/countries \(ODbL 1\.0\).*\(MIT\).*public domain.*CC0/);
      // the MIT sources ask for their copyright lines and the permission notice
      expect(file.sources.filter((source) => source.includes('(MIT)'))).toEqual([
        expect.stringContaining('Copyright (c) 2026 kare90216-ai'),
        expect.stringContaining('Copyright (c) 2024 DudychMarian'),
      ]);
      expect(file.mitPermissionNotice).toContain('shall be included in all copies');
    }
    expect(Object.keys(otherNames.names)).toEqual(data.countries.map((c) => c.code));
  });

  it.each([
    ['IT', { currencyCode: 'EUR', drivingSide: 'right', emergencyNumber: '112', timeZones: ['Europe/Rome'] }],
    ['JP', { currencyCode: 'JPY', drivingSide: 'left', plugTypes: ['A', 'B'], voltage: '100 V' }],
    ['GB', { currencyCode: 'GBP', drivingSide: 'left', plugTypes: ['G'], callingCode: '+44' }],
    ['US', { currencyCode: 'USD', drivingSide: 'right', emergencyNumber: '911', callingCode: '+1' }],
    ['CH', { currencyCode: 'CHF', plugTypes: ['C', 'J'], emergencyNumber: '112' }],
    ['TH', { currencyCode: 'THB', drivingSide: 'left', timeZones: ['Asia/Bangkok'] }],
    ['PA', { currencyCode: 'USD', drivingSide: 'right' }],
  ])('has the right facts for %s', (code, expected) => {
    expect(data.countries.find((c) => c.code === code)).toMatchObject(expected);
  });
});

/**
 * What a traveler dials, from the travel advice of governments, the lists of regulators and the two
 * lists phones themselves use (Android's emergency numbers and libphonenumber). A refresh of the
 * country data must not change one of these without somebody looking it up again. `undefined`: the
 * sources contradict each other, so the app says that it does not know.
 */
const EMERGENCY_NUMBERS: Record<string, string | undefined> = {
  AE: '999 (police), 998 (ambulance), 997 (fire)',
  AF: '119 (police), 102 (ambulance), 112 (fire)',
  AG: '911',
  AO: '111, 112 (ambulance), 115 (fire)',
  AR: '911 or 101 (police), 107 (ambulance), 100 (fire)',
  AT: '112',
  AU: '000',
  AW: '100 (police), 911 (fire, ambulance)',
  BB: '211 (police), 511 (ambulance), 311 (fire)',
  BD: '999',
  BE: '112',
  BF: '17 (police), 18 (fire, ambulance)',
  BI: '112',
  BJ: '117 (police), 112 (ambulance), 118 (fire)',
  BN: '993 (police), 991 (ambulance), 995 (fire)',
  BO: '110 (police), 118 (ambulance), 119 (fire)',
  BQ: '911',
  BR: '190 (police), 192 (ambulance), 193 (fire)',
  BS: '911',
  BT: '113 (police), 112 (ambulance), 110 (fire)',
  BW: '999 (police), 997 (ambulance), 998 (fire)',
  BZ: '911',
  CA: '911',
  CD: undefined,
  CF: '117 (police), 118 (fire)',
  CG: '117 (police), 118 (fire, ambulance)',
  CH: '112',
  CI: '111 or 170 (police), 185 (ambulance), 180 (fire)',
  CK: '999 (police), 998 (ambulance), 996 (fire)',
  CL: '133 (police), 131 (ambulance), 132 (fire)',
  CM: '117 (police), 119 (ambulance), 118 (fire)',
  CN: '110 (police), 120 (ambulance), 119 (fire)',
  CO: '123',
  CR: '911',
  CU: '106 (police), 104 (ambulance), 105 (fire)',
  CV: '132 (police), 130 (ambulance), 131 (fire)',
  CW: '911 (police, fire), 912 (ambulance)',
  CY: '112',
  DE: '112',
  DJ: '17 (police), 18 (fire, ambulance)',
  DM: '999',
  DO: '911',
  DZ: '17 or 1548 (police), 14 or 1021 (fire, ambulance)',
  EC: '911',
  EG: '122 (police), 123 (ambulance), 180 (fire)',
  EH: '190 (police), 150 (fire, ambulance), 177 (police outside cities)',
  ER: '113 (police), 114 (ambulance), 116 (fire)',
  ES: '112',
  ET: '991 or 911 (police), 907 (ambulance), 939 (fire)',
  FJ: '917 (police), 911 (fire, ambulance)',
  FM: '911',
  FO: '112',
  FR: '112',
  GA: '177 (police), 18 (fire)',
  GB: '999',
  GD: '911, 434 (ambulance)',
  GE: '112',
  GH: '112',
  GL: '112',
  GM: '117 (police), 116 (ambulance), 118 (fire)',
  GN: '117 (police), 18 (fire)',
  GP: '112',
  GQ: '113 (police), 115 (fire, ambulance)',
  GR: '112',
  GS: undefined,
  GT: '110 (police), 122 or 123 (fire, ambulance)',
  GW: '117 (police), 119 (ambulance), 118 (fire)',
  GY: '911 (police), 913 (ambulance), 912 (fire)',
  HK: '999',
  HN: '911',
  HT: '114 (police), 116 (ambulance), 115 (fire)',
  ID: '110 (police), 118 or 119 (ambulance), 113 (fire)',
  IE: '112',
  IL: '100 (police), 101 (ambulance), 102 (fire)',
  IN: '112',
  IQ: '911 or 104 (police), 122 (ambulance), 115 (fire)',
  IS: '112',
  IT: '112',
  JM: '119 (police), 110 (fire, ambulance)',
  JO: '911',
  JP: '110 (police), 119 (fire, ambulance)',
  KE: '999',
  KG: '102 (police), 103 (ambulance), 101 (fire)',
  KH: '117 (police), 119 (ambulance), 118 (fire)',
  KI: '192 or 992 (police), 994 (ambulance), 193 or 993 (fire)',
  KM: '17 (police), 772-03-73 (ambulance), 18 (fire)',
  KN: '911 (police, ambulance), 333 (fire)',
  KP: undefined,
  KR: '112 (police), 119 (fire, ambulance)',
  LA: '1191 (police), 1195 or 1623 (ambulance), 1190 (fire)',
  LB: '112 (police), 140 (ambulance), 175 (fire)',
  LC: '999 (police), 911 (fire, ambulance)',
  LK: '119 (police), 1990 (ambulance), 110 (fire)',
  LR: '911 (police)',
  LS: '112',
  LY: undefined,
  MA: '190 (police), 150 (fire, ambulance), 177 (police outside cities)',
  ME: '112',
  MG: '117 (police, ambulance), 118 (fire)',
  MH: '625-8666 (police)',
  MK: '112',
  ML: '17 (police), 15 (ambulance), 18 (fire)',
  MN: '102 (police), 103 (ambulance), 101 (fire)',
  MO: '999',
  MR: '117 (police), 101 (ambulance), 118 (fire)',
  MS: '999',
  MU: '999 (police), 114 (ambulance), 115 (fire)',
  MV: '119 (police), 102 (ambulance), 118 (fire)',
  MW: '997 (police), 998 (ambulance), 999 (fire)',
  MX: '911',
  MY: '999',
  MZ: '119 or 112 (police), 117 (ambulance), 198 (fire)',
  NA: '10111 (police), 112 (from mobiles)',
  NC: '17 (police), 15 (ambulance), 18 (fire)',
  NE: '17 (police), 15 (ambulance), 18 (fire)',
  NF: '000',
  NG: '112',
  NI: '118 (police), 128 (ambulance), 115 (fire)',
  NO: '112 (police), 113 (ambulance), 110 (fire)',
  NP: '100 (police), 102 (ambulance), 101 (fire)',
  NR: '110 (police), 111 (ambulance), 112 (fire)',
  NU: '999',
  NZ: '111',
  OM: '9999',
  PA: '911, 104 (police), 103 (fire)',
  PE: '105 (police), 106 (ambulance), 116 (fire)',
  PF: '17 (police), 15 (ambulance), 18 (fire)',
  PG: '112 (police), 111 (ambulance), 110 (fire)',
  PH: '911',
  PK: '15 (police), 1122 or 115 (ambulance), 1122 or 16 (fire)',
  PM: '17 (police), 15 (ambulance), 18 (fire)',
  PR: '911',
  PT: '112',
  PW: '911',
  QA: '999',
  RS: '192 (police), 194 (ambulance), 193 (fire)',
  RW: '112 (police), 912 (ambulance)',
  SA: '911',
  SB: '999 (police), 111 (ambulance), 988 (fire)',
  SC: '999',
  SD: '999 (police), 333 (ambulance), 777 (fire)',
  SG: '999 (police), 995 (fire, ambulance)',
  SJ: '112 (police), 113 (ambulance), 110 (fire)',
  SL: undefined,
  SM: '112 or 113 (police), 118 (ambulance), 115 (fire)',
  SN: '17 (police), 1515 (ambulance), 18 (fire)',
  SO: '888 (police), 999 (ambulance), 555 (fire)',
  SR: '115 (police), 113 (ambulance), 110 (fire)',
  SS: '777 (police)',
  ST: '113 (police), 112 (fire, ambulance)',
  SV: '911',
  SX: '911 (police), 912 (ambulance), 919 (fire)',
  SY: '112 (police), 110 (ambulance), 113 (fire)',
  SZ: '999 (police), 977 (ambulance), 933 (fire)',
  TC: '911',
  TD: '17 (police), 18 (fire, ambulance)',
  TF: undefined,
  TG: '117 (police), 8200 (ambulance), 118 (fire)',
  TH: '191 (police), 1669 (ambulance), 199 (fire)',
  TJ: '102 (police), 103 (ambulance), 101 (fire)',
  TL: '112 (police), 110 (ambulance), 115 (fire)',
  TM: '002 (police), 003 (ambulance), 001 (fire)',
  TN: '197 (police), 190 (ambulance), 198 (fire)',
  TO: '911',
  TR: '112',
  TT: '999 (police), 811 (ambulance), 990 (fire)',
  TV: '911',
  TW: '110 (police), 119 (fire, ambulance)',
  TZ: '112',
  UA: '102 (police), 103 (ambulance), 101 (fire)',
  UG: '999',
  US: '911',
  UZ: '102 (police), 103 (ambulance), 101 (fire)',
  VA: '112',
  VC: '911',
  VE: '911',
  VI: '911',
  VN: '113 (police), 115 (ambulance), 114 (fire)',
  VU: '111 (police), 112 or 115 (ambulance), 113 (fire)',
  WF: '17 (police), 15 (ambulance), 18 (fire)',
  WS: '911',
  XK: '112',
  YE: '199 or 194 (police), 191 (fire, ambulance)',
  ZA: '10111 (police), 10177 (ambulance), 112 (from mobiles)',
  ZM: '999 or 991 (police), 992 (ambulance), 993 (fire)',
  ZW: '999, 112 (from mobiles)',
};

it('gives the emergency numbers that work in the country', () => {
  const given = Object.fromEntries(
    Object.keys(EMERGENCY_NUMBERS).map((code) => [
      code,
      data.countries.find((c) => c.code === code)?.emergencyNumber,
    ]),
  );
  expect(given).toEqual(EMERGENCY_NUMBERS);
});

describe('country', () => {
  it('finds by ISO code in any case and returns a copy', async () => {
    const { facts } = provider();

    const first = await facts.country(' it ');
    first?.languages.push('changed by the caller');

    await expect(facts.country('IT')).resolves.toMatchObject({ name: 'Italy', languages: ['Italian'] });
  });

  it.each(['ZZ', 'UK', 'ITA', '', 'Italy', '__proto__', 'constructor'])('knows no code %j', async (code) => {
    await expect(provider().facts.country(code)).resolves.toBeNull();
  });
});

describe('findCountry', () => {
  it.each([
    ['Georgia', 'GE'],
    ['South Georgia', 'GS'],
    ['Niger', 'NE'],
    ['Nigeria', 'NG'],
    ['Guinea', 'GN'],
    ['Guinea-Bissau', 'GW'],
    ['guinea bissau', 'GW'],
    ['Equatorial Guinea', 'GQ'],
    ['Papua New Guinea', 'PG'],
    ['Dominica', 'DM'],
    ['Dominican Republic', 'DO'],
    ['Republic of the Congo', 'CG'],
    ['Congo-Brazzaville', 'CG'],
    ['Democratic Republic of the Congo', 'CD'],
    ['DR Congo', 'CD'],
    ['DRC', 'CD'],
    ['Congo-Kinshasa', 'CD'],
    ['Korea', 'KR'],
    ['South Korea', 'KR'],
    ['Republic of Korea', 'KR'],
    ['North Korea', 'KP'],
    ['Sudan', 'SD'],
    ['South Sudan', 'SS'],
    ['Samoa', 'WS'],
    ['American Samoa', 'AS'],
    ['Ireland', 'IE'],
    ['Northern Ireland', 'GB'],
    ['Holland', 'NL'],
    ['The Netherlands', 'NL'],
    ['UK', 'GB'],
    ['U.K.', 'GB'],
    ['United Kingdom', 'GB'],
    ['England', 'GB'],
    ['USA', 'US'],
    ['U.S.A.', 'US'],
    ['the United States of America', 'US'],
    ['Czechia', 'CZ'],
    ['Czech Republic', 'CZ'],
    ['Ivory Coast', 'CI'],
    ['Côte d’Ivoire', 'CI'],
    ['cote d ivoire', 'CI'],
    ['CURAÇAO', 'CW'],
    ['curacao', 'CW'],
    ['Reunion', 'RE'],
    ['Aland Islands', 'AX'],
    ['St. Lucia', 'LC'],
    ['St.Lucia', 'LC'],
    ['Saint Kitts & Nevis', 'KN'],
    ['Trinidad and Tobago', 'TT'],
    ['British Virgin Islands', 'VG'],
    ['United States Virgin Islands', 'VI'],
    ['Sint Maarten', 'SX'],
    ['Saint Martin', 'MF'],
    ['Türkiye', 'TR'],
    ['Turkey', 'TR'],
    ['Burma', 'MM'],
    ['Myanmar', 'MM'],
    ['Swaziland', 'SZ'],
    ['East Timor', 'TL'],
    ['Cape Verde', 'CV'],
    ['North Macedonia', 'MK'],
    ['Macedonia', 'MK'],
    ['Vatican', 'VA'],
    ['Vatican City', 'VA'],
    ['Palestine', 'PS'],
    ['Russia', 'RU'],
    ['Vietnam', 'VN'],
    ['Viet Nam', 'VN'],
    ['Laos', 'LA'],
    ['Syria', 'SY'],
    ['Iran', 'IR'],
    ['Brunei', 'BN'],
    ['Moldova', 'MD'],
    ['Tanzania', 'TZ'],
    ['Bolivia', 'BO'],
    ['Venezuela', 'VE'],
    ['Taiwan', 'TW'],
    ['Hong Kong', 'HK'],
    ['Macau', 'MO'],
    ['Macao', 'MO'],
    ['UAE', 'AE'],
    ['Kosovo', 'XK'],
    ['Micronesia', 'FM'],
    ['Deutschland', 'DE'],
    ['Italia', 'IT'],
    ['España', 'ES'],
    ['espana', 'ES'],
    ['Österreich', 'AT'],
    ['Schweiz', 'CH'],
    ['Suisse', 'CH'],
    ['Polska', 'PL'],
    ['日本', 'JP'],
    ['中国', 'CN'],
    ['한국', 'KR'],
    ['북한', 'KP'],
    ['香港', 'HK'],
    ['대한민국', 'KR'],
    ['Ελλάδα', 'GR'],
    ['Россия', 'RU'],
    ['مصر', 'EG'],
    ['  italy  ', 'IT'],
  ])('%j is %s', async (name, code) => {
    await expect(provider().facts.findCountry(name)).resolves.toMatchObject({ code });
  });

  it.each([
    'Congo',
    'Virgin Islands',
    'Nige',
    'Guine',
    'United',
    'Saint',
    'Islands',
    'Rome, Italy',
    'Paris',
    'DE',
    'Atlantis',
    '',
    '   ',
    '...',
    'constructor',
    'x'.repeat(10_000),
  ])('does not guess for %j', async (name) => {
    await expect(provider().facts.findCountry(name)).resolves.toBeNull();
  });

  it('finds every country by the name it shows', async () => {
    const { facts } = provider();

    const wrong: string[] = [];
    for (const { code, name } of data.countries) {
      if ((await facts.findCountry(name))?.code !== code) wrong.push(`${code} ${name}`);
    }

    expect(wrong).toEqual([]);
  });
});

describe('holidays', () => {
  const holiday = (date: string, name: string, extra: object = {}) => ({
    date,
    name,
    countryCode: 'IT',
    nationalHoliday: true,
    subdivisionCodes: null,
    holidayTypes: ['Public'],
    ...extra,
  });
  const byYear: Record<string, object[]> = {
    '2026': [
      holiday('2026-01-01', 'New Year’s Day'),
      holiday('2026-12-19', 'Before the trip'),
      holiday('2026-12-26', 'St. Stephen’s Day'),
      holiday('2026-12-25', 'Christmas Day'),
    ],
    '2027': [
      holiday('2027-01-01', 'New Year’s Day'),
      holiday('2027-01-05', 'Last day of the trip', { holidayTypes: ['Bank', 'Public'] }),
      holiday('2027-01-02', 'Regional only', { nationalHoliday: false, subdivisionCodes: ['IT-25'] }),
      holiday('2027-01-03', 'Bank only', { holidayTypes: ['Bank'] }),
      holiday('2027-01-06', 'Epiphany'),
    ],
  };
  const nager = (call: Call) => byYear[call.url.pathname.split('/').at(-1) ?? ''] ?? [];
  const range = { countryCode: 'it', start: '2026-12-20', end: '2027-01-05' };

  it('fetches every year the range touches and keeps the public holidays in it', async () => {
    const { facts, calls } = provider(nager);

    await expect(facts.holidays(range)).resolves.toEqual([
      { date: '2026-12-25', name: 'Christmas Day' },
      { date: '2026-12-26', name: 'St. Stephen’s Day' },
      { date: '2027-01-01', name: 'New Year’s Day' },
      { date: '2027-01-02', name: 'Regional only (not in every region)' },
      { date: '2027-01-05', name: 'Last day of the trip' },
    ]);
    expect(calls.map((c) => c.url.href)).toEqual([
      'https://nagerholidays.com/api/v4/Holidays/IT/2026',
      'https://nagerholidays.com/api/v4/Holidays/IT/2027',
    ]);
    expect(calls[0]?.headers.get('user-agent')).toContain('Cicerone/');
  });

  it('says in which nations of the United Kingdom a holiday is one', async () => {
    const nations = (codes: string[]) => ({
      nationalHoliday: false,
      subdivisionCodes: codes.map((code) => `GB-${code}`),
    });
    const { facts } = provider(() => [
      holiday('2026-01-01', 'New Year’s Day', nations(['ENG', 'NIR', 'SCT', 'WLS'])),
      holiday('2026-01-02', '2 January', nations(['SCT'])),
      holiday('2026-04-06', 'Easter Monday', nations(['ENG', 'WLS', 'NIR'])),
      holiday('2026-08-03', 'Summer Bank Holiday', nations(['SCT'])),
      holiday('2026-08-31', 'Summer Bank Holiday', nations(['ENG', 'WLS', 'NIR'])),
    ]);

    const found = await facts.holidays({ countryCode: 'GB', start: '2026-01-01', end: '2026-12-31' });

    expect(found?.map((h) => h.name)).toEqual([
      'New Year’s Day',
      '2 January (Scotland)',
      'Easter Monday (England, Wales, and Northern Ireland)',
      'Summer Bank Holiday (Scotland)',
      'Summer Bank Holiday (England, Wales, and Northern Ireland)',
    ]);
  });

  it('includes both ends of the range', async () => {
    const { facts } = provider(nager);

    const found = await facts.holidays({ countryCode: 'IT', start: '2026-12-25', end: '2026-12-25' });

    expect(found?.map((h) => h.date)).toEqual(['2026-12-25']);
  });

  it('says that there are none only when it knows', async () => {
    const { facts } = provider(nager);

    await expect(
      facts.holidays({ countryCode: 'IT', start: '2026-12-20', end: '2026-12-24' }),
    ).resolves.toEqual([]);
  });

  it('keeps each year for 30 days', async () => {
    const { facts, calls, advance } = provider(nager);

    await facts.holidays(range);
    advance(30 * 86_400 - 1);
    await facts.holidays({ countryCode: 'IT', start: '2027-01-01', end: '2027-01-31' });
    expect(calls).toHaveLength(2);
    advance(2);
    await facts.holidays({ countryCode: 'IT', start: '2027-01-01', end: '2027-01-31' });
    expect(calls).toHaveLength(3);
  });

  it('does not pass off half a list as all when one of the years fails, and retries later', async () => {
    let down = true;
    const { facts, calls, advance } = provider((call) =>
      down && call.url.pathname.endsWith('/2027') ? json({}, 500) : nager(call),
    );

    await expect(facts.holidays(range)).resolves.toBeNull();
    down = false;
    await expect(facts.holidays(range)).resolves.toBeNull();
    advance(601);
    await expect(facts.holidays(range)).resolves.toHaveLength(5);
    // the year that worked was not fetched again
    expect(calls.filter((c) => c.url.pathname.endsWith('/2026'))).toHaveLength(1);
  });

  it.each([
    ['404', () => json({ title: 'Not Found' }, 404)],
    ['an empty body', () => new Response('')],
    ['204', () => new Response(null, { status: 204 })],
  ])('knows nothing of a country that is answered with %s', async (_, reply) => {
    const { facts, calls, warnings } = provider(reply);

    await expect(facts.holidays(range)).resolves.toBeNull();
    // that is an answer, and kept like one
    await expect(facts.holidays(range)).resolves.toBeNull();
    expect(calls).toHaveLength(2);
    expect(warnings).toEqual([]);
  });

  it.each([
    ['a network error', () => new TypeError('fetch failed')],
    ['HTML', () => new Response('<html></html>')],
    ['an unexpected shape', () => ({ holidays: [] })],
  ])('knows nothing and says so in the log on %s', async (_, reply) => {
    const { facts, warnings } = provider(reply);

    await expect(facts.holidays(range)).resolves.toBeNull();
    expect(warnings).toContain('lookup failed');
  });

  it.each([
    { countryCode: 'ITA', start: '2027-01-01', end: '2027-01-02' },
    { countryCode: '../', start: '2027-01-01', end: '2027-01-02' },
    { countryCode: 'IT', start: '2027-02-30', end: '2027-03-02' },
    { countryCode: 'IT', start: '2027-03-02', end: '2027-03-01' },
    { countryCode: 'IT', start: 'tomorrow', end: '2027-03-01' },
  ])('does not ask for %j', async (q) => {
    const { facts, calls } = provider(nager);

    await expect(facts.holidays(q)).resolves.toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('never fetches more than three years', async () => {
    const { facts, calls } = provider(nager);

    await facts.holidays({ countryCode: 'IT', start: '2027-01-01', end: '2099-01-01' });

    expect(calls).toHaveLength(3);
  });

  it('stops when the caller aborts', async () => {
    const { facts, calls } = provider(hang);
    const controller = new AbortController();

    const pending = facts.holidays({ ...range, signal: controller.signal });
    await expect.poll(() => calls.length).toBe(2);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
  });
});

describe('Eid', () => {
  const nothing = () => json({ title: 'Not Found' }, 404);

  // the dates the calendar of Saudi Arabia gave, or gives, for the first day
  it.each([
    ['2024-04-10', 'Eid al-Fitr'],
    ['2024-06-16', 'Eid al-Adha'],
    ['2025-03-30', 'Eid al-Fitr'],
    ['2025-06-06', 'Eid al-Adha'],
    ['2026-03-20', 'Eid al-Fitr'],
    ['2026-05-27', 'Eid al-Adha'],
    ['2027-05-16', 'Eid al-Adha'],
  ])('expects %s to be the first day of %s', async (date, name) => {
    const { facts } = provider(nothing);
    const start = addDays(date, -3);

    const turkey = await facts.holidays({ countryCode: 'TR', start, end: addDays(date, 8) });
    expect(turkey).toEqual(
      [0, 1, 2].map((n) => ({ date: addDays(date, n), name: `${name} (expected date)` })),
    );
    // one public holiday where Muslims are a minority
    const singapore = await facts.holidays({ countryCode: 'SG', start, end: addDays(date, 8) });
    expect(singapore).toEqual([{ date, name: `${name} (expected date)` }]);
    await expect(facts.holidays({ countryCode: 'JP', start, end: addDays(date, 8) })).resolves.toBeNull();
  });

  it('shows the days that are left of it to a trip that starts in the middle', async () => {
    const found = await provider(nothing).facts.holidays({
      countryCode: 'AE',
      start: '2026-03-21',
      end: '2026-03-28',
    });

    expect(found?.map((h) => h.date)).toEqual(['2026-03-21', '2026-03-22']);
  });

  it('adds it to the holidays of a country the service covers, unless it is among them', async () => {
    const listed = (names: [string, string][]) => () =>
      names.map(([date, name]) => ({
        date,
        name,
        nationalHoliday: true,
        subdivisionCodes: null,
        holidayTypes: ['Public'],
      }));
    const range = { countryCode: 'EG', start: '2026-05-01', end: '2026-06-10' };

    const without = await provider(listed([['2026-05-07', 'Labour Day']])).facts.holidays(range);
    expect(without?.map((h) => h.date)).toEqual(['2026-05-07', '2026-05-27', '2026-05-28', '2026-05-29']);
    const withIt = await provider(listed([['2026-05-28', 'Eid Al-Adha']])).facts.holidays(range);
    expect(withIt).toEqual([{ date: '2026-05-28', name: 'Eid Al-Adha' }]);
  });
});

describe('fx', () => {
  const eurJpy = { date: '2027-02-26', base: 'EUR', quote: 'JPY', rate: 163.42 };

  it('returns the dated Frankfurter v2 rate', async () => {
    const { facts, calls } = provider(() => eurJpy);

    await expect(facts.fx({ base: 'eur', quote: 'jpy' })).resolves.toEqual({
      base: 'EUR',
      quote: 'JPY',
      rate: 163.42,
      date: '2027-02-26',
      provider: 'Frankfurter',
    });
    expect(calls.map((c) => c.url.href)).toEqual(['https://api.frankfurter.dev/v2/rate/EUR/JPY']);
  });

  it('keeps a rate for twelve hours and no longer', async () => {
    const { facts, calls, advance } = provider(() => eurJpy);

    await facts.fx({ base: 'EUR', quote: 'JPY' });
    advance(12 * 3_600 - 1);
    await facts.fx({ base: 'EUR', quote: 'JPY' });
    expect(calls).toHaveLength(1);
    advance(2);
    await facts.fx({ base: 'EUR', quote: 'JPY' });
    expect(calls).toHaveLength(2);
  });

  it('knows that a currency is worth one of itself without asking', async () => {
    const { facts, calls } = provider();

    await expect(facts.fx({ base: 'chf', quote: 'CHF' })).resolves.toEqual({
      base: 'CHF',
      quote: 'CHF',
      rate: 1,
      date: '2027-03-01',
      provider: 'identity',
    });
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['an unknown currency', () => json({ message: 'not found' }, 404)],
    ['an invalid currency', () => json({ message: 'invalid' }, 422)],
    ['a server error', () => json({}, 500)],
    ['a network error', () => new TypeError('fetch failed')],
    ['another pair', () => ({ ...eurJpy, quote: 'CNY' })],
    ['a rate of zero', () => ({ ...eurJpy, rate: 0 })],
    ['a rate without a date', () => ({ base: 'EUR', quote: 'JPY', rate: 163 })],
    ['a rate that is months old', () => ({ ...eurJpy, date: '2026-11-30' })],
  ])('returns null for %s', async (_, reply) => {
    await expect(provider(reply).facts.fx({ base: 'EUR', quote: 'JPY' })).resolves.toBeNull();
  });

  it('tries again soon after a failure', async () => {
    let down = true;
    const { facts, advance } = provider(() => (down ? json({}, 500) : eurJpy));

    await expect(facts.fx({ base: 'EUR', quote: 'JPY' })).resolves.toBeNull();
    down = false;
    advance(601);
    await expect(facts.fx({ base: 'EUR', quote: 'JPY' })).resolves.toMatchObject({ rate: 163.42 });
  });

  it.each(['EU', 'EURO', 'E/R', ''])('does not put %j into a URL', async (code) => {
    const { facts, calls } = provider(() => eurJpy);

    await expect(facts.fx({ base: code, quote: 'JPY' })).resolves.toBeNull();
    await expect(facts.fx({ base: 'EUR', quote: code })).resolves.toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('stops when the caller aborts', async () => {
    const { facts, calls } = provider(hang);
    const controller = new AbortController();

    const pending = facts.fx({ base: 'EUR', quote: 'JPY', signal: controller.signal });
    await expect.poll(() => calls.length).toBe(1);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
  });
});
