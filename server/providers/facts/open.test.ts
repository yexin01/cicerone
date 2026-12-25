import { describe, expect, it } from 'vitest';
import { z } from 'zod';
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
  emergencyNumber: z
    .string()
    .regex(/^[\d +-]{2,14}( \([a-z ,]+\))?(, [\d +-]{2,14} \([a-z ,]+\))*$/)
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
        c.emergencyNumber &&
        c.callingCode &&
        c.timeZones
      );
    });

    expect(incomplete).toEqual([]);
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
  ])('has the right facts for %s', (code, expected) => {
    expect(data.countries.find((c) => c.code === code)).toMatchObject(expected);
  });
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

  it('fetches every year the range touches and keeps national public holidays in it', async () => {
    const { facts, calls } = provider(nager);

    await expect(facts.holidays(range)).resolves.toEqual([
      { date: '2026-12-25', name: 'Christmas Day' },
      { date: '2026-12-26', name: 'St. Stephen’s Day' },
      { date: '2027-01-01', name: 'New Year’s Day' },
      { date: '2027-01-05', name: 'Last day of the trip' },
    ]);
    expect(calls.map((c) => c.url.href)).toEqual([
      'https://nagerholidays.com/api/v4/Holidays/IT/2026',
      'https://nagerholidays.com/api/v4/Holidays/IT/2027',
    ]);
    expect(calls[0]?.headers.get('user-agent')).toContain('Cicerone/');
  });

  it('includes both ends of the range', async () => {
    const { facts } = provider(nager);

    const found = await facts.holidays({ countryCode: 'IT', start: '2026-12-25', end: '2026-12-25' });

    expect(found.map((h) => h.date)).toEqual(['2026-12-25']);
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

  it('returns nothing, not half a list, when one of the years fails, and retries later', async () => {
    let down = true;
    const { facts, calls, advance } = provider((call) =>
      down && call.url.pathname.endsWith('/2027') ? json({}, 500) : nager(call),
    );

    await expect(facts.holidays(range)).resolves.toEqual([]);
    down = false;
    await expect(facts.holidays(range)).resolves.toEqual([]);
    advance(601);
    await expect(facts.holidays(range)).resolves.toHaveLength(4);
    // the year that worked was not fetched again
    expect(calls.filter((c) => c.url.pathname.endsWith('/2026'))).toHaveLength(1);
  });

  it.each([
    ['404', () => json({ title: 'Not Found' }, 404)],
    ['an empty body', () => new Response('')],
    ['204', () => new Response(null, { status: 204 })],
  ])('treats %s as a country without data', async (_, reply) => {
    const { facts, warnings } = provider(reply);

    await expect(facts.holidays(range)).resolves.toEqual([]);
    expect(warnings).toEqual([]);
  });

  it.each([
    ['a network error', () => new TypeError('fetch failed')],
    ['HTML', () => new Response('<html></html>')],
    ['an unexpected shape', () => ({ holidays: [] })],
  ])('returns nothing and says so in the log on %s', async (_, reply) => {
    const { facts, warnings } = provider(reply);

    await expect(facts.holidays(range)).resolves.toEqual([]);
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

    await expect(facts.holidays(q)).resolves.toEqual([]);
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
