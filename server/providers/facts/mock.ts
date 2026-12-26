/** A small, fixed table of country facts, holidays and exchange rates for demo mode. */
import { normalizeText } from '../geocoding/cities.ts';
import type { CountryFacts, FactsProvider, PublicHoliday } from '../../types.ts';
import type { ProviderContext } from '../context.ts';

type Info = CountryFacts & {
  localName: string;
  holidays: [monthDay: string, name: string, localName?: string][];
};

const euro = { currencyCode: 'EUR', currencyName: 'Euro', currencySymbol: '€' };

const COUNTRIES: readonly Info[] = [
  {
    code: 'IT',
    name: 'Italy',
    localName: 'Italia',
    capital: 'Rome',
    ...euro,
    languages: ['Italian'],
    drivingSide: 'right',
    plugTypes: ['C', 'F', 'L'],
    voltage: '230 V',
    emergencyNumber: '112',
    callingCode: '+39',
    timeZones: ['Europe/Rome'],
    holidays: [
      ['01-01', 'New Year’s Day', 'Capodanno'],
      ['04-25', 'Liberation Day'],
      ['05-01', 'Labour Day'],
      ['06-02', 'Republic Day'],
      ['08-15', 'Assumption Day', 'Ferragosto'],
      ['11-01', 'All Saints’ Day'],
      ['12-08', 'Immaculate Conception'],
      ['12-25', 'Christmas Day', 'Natale'],
      ['12-26', 'St Stephen’s Day'],
    ],
  },
  {
    code: 'PT',
    name: 'Portugal',
    localName: 'Portugal',
    capital: 'Lisbon',
    ...euro,
    languages: ['Portuguese'],
    drivingSide: 'right',
    plugTypes: ['C', 'F'],
    voltage: '230 V',
    emergencyNumber: '112',
    callingCode: '+351',
    timeZones: ['Europe/Lisbon', 'Atlantic/Azores'],
    holidays: [
      ['01-01', 'New Year’s Day'],
      ['04-25', 'Freedom Day'],
      ['05-01', 'Labour Day'],
      ['06-10', 'Portugal Day'],
      ['08-15', 'Assumption Day'],
      ['10-05', 'Republic Day'],
      ['11-01', 'All Saints’ Day'],
      ['12-01', 'Restoration of Independence'],
      ['12-08', 'Immaculate Conception'],
      ['12-25', 'Christmas Day', 'Natal'],
    ],
  },
  {
    code: 'JP',
    name: 'Japan',
    localName: '日本',
    capital: 'Tokyo',
    currencyCode: 'JPY',
    currencyName: 'Yen',
    currencySymbol: '¥',
    languages: ['Japanese'],
    drivingSide: 'left',
    plugTypes: ['A', 'B'],
    voltage: '100 V',
    emergencyNumber: '110 (police), 119 (fire, ambulance)',
    callingCode: '+81',
    timeZones: ['Asia/Tokyo'],
    holidays: [
      ['01-01', 'New Year’s Day'],
      ['02-11', 'National Foundation Day'],
      ['04-29', 'Showa Day'],
      ['05-03', 'Constitution Memorial Day'],
      ['05-04', 'Greenery Day'],
      ['05-05', 'Children’s Day'],
      ['11-03', 'Culture Day'],
      ['11-23', 'Labour Thanksgiving Day'],
    ],
  },
  {
    code: 'FR',
    name: 'France',
    localName: 'France',
    capital: 'Paris',
    ...euro,
    languages: ['French'],
    drivingSide: 'right',
    plugTypes: ['C', 'E'],
    voltage: '230 V',
    emergencyNumber: '112',
    callingCode: '+33',
    timeZones: ['Europe/Paris'],
    holidays: [
      ['01-01', 'New Year’s Day'],
      ['05-01', 'Labour Day'],
      ['05-08', 'Victory in Europe Day'],
      ['07-14', 'Bastille Day'],
      ['08-15', 'Assumption Day'],
      ['11-01', 'All Saints’ Day'],
      ['11-11', 'Armistice Day'],
      ['12-25', 'Christmas Day', 'Noël'],
    ],
  },
  {
    code: 'ES',
    name: 'Spain',
    localName: 'España',
    capital: 'Madrid',
    ...euro,
    languages: ['Spanish'],
    drivingSide: 'right',
    plugTypes: ['C', 'F'],
    voltage: '230 V',
    emergencyNumber: '112',
    callingCode: '+34',
    timeZones: ['Europe/Madrid', 'Atlantic/Canary'],
    holidays: [
      ['01-01', 'New Year’s Day'],
      ['01-06', 'Epiphany'],
      ['05-01', 'Labour Day'],
      ['08-15', 'Assumption Day'],
      ['10-12', 'National Day'],
      ['11-01', 'All Saints’ Day'],
      ['12-06', 'Constitution Day'],
      ['12-08', 'Immaculate Conception'],
      ['12-25', 'Christmas Day', 'Navidad'],
    ],
  },
  {
    code: 'US',
    name: 'United States',
    localName: 'United States',
    capital: 'Washington, D.C.',
    currencyCode: 'USD',
    currencyName: 'US Dollar',
    currencySymbol: '$',
    languages: ['English'],
    drivingSide: 'right',
    plugTypes: ['A', 'B'],
    voltage: '120 V',
    emergencyNumber: '911',
    callingCode: '+1',
    timeZones: ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles'],
    holidays: [
      ['01-01', 'New Year’s Day'],
      ['06-19', 'Juneteenth'],
      ['07-04', 'Independence Day'],
      ['11-11', 'Veterans Day'],
      ['12-25', 'Christmas Day'],
    ],
  },
  {
    code: 'GB',
    name: 'United Kingdom',
    localName: 'United Kingdom',
    capital: 'London',
    currencyCode: 'GBP',
    currencyName: 'Pound Sterling',
    currencySymbol: '£',
    languages: ['English'],
    drivingSide: 'left',
    plugTypes: ['G'],
    voltage: '230 V',
    emergencyNumber: '999',
    callingCode: '+44',
    timeZones: ['Europe/London'],
    holidays: [
      ['01-01', 'New Year’s Day'],
      ['12-25', 'Christmas Day'],
      ['12-26', 'Boxing Day'],
    ],
  },
  {
    code: 'DE',
    name: 'Germany',
    localName: 'Deutschland',
    capital: 'Berlin',
    ...euro,
    languages: ['German'],
    drivingSide: 'right',
    plugTypes: ['C', 'F'],
    voltage: '230 V',
    emergencyNumber: '112',
    callingCode: '+49',
    timeZones: ['Europe/Berlin'],
    holidays: [
      ['01-01', 'New Year’s Day'],
      ['05-01', 'Labour Day'],
      ['10-03', 'German Unity Day'],
      ['12-25', 'Christmas Day'],
      ['12-26', 'Second Day of Christmas'],
    ],
  },
];

/** Units per euro, frozen. */
const PER_EUR: Record<string, number> = {
  EUR: 1,
  USD: 1.08,
  GBP: 0.85,
  JPY: 160,
  CHF: 0.95,
  CAD: 1.48,
  AUD: 1.65,
  CNY: 7.8,
  SEK: 11.3,
  NOK: 11.6,
  DKK: 7.46,
  PLN: 4.3,
  CZK: 25,
  TRY: 38,
  THB: 37.5,
  INR: 92,
  MAD: 10.8,
  BRL: 6,
};

function factsOf({ holidays: _holidays, localName: _localName, ...facts }: Info): CountryFacts {
  return facts;
}

export function createMockFacts(ctx?: ProviderContext): FactsProvider {
  const today = () => (ctx?.now() ?? new Date()).toISOString().slice(0, 10);
  return {
    country(code) {
      const info = COUNTRIES.find((c) => c.code === code.toUpperCase());
      return Promise.resolve(info ? factsOf(info) : null);
    },
    findCountry(name) {
      const wanted = normalizeText(name.trim());
      const info = COUNTRIES.find(
        (c) => normalizeText(c.name) === wanted || normalizeText(c.localName) === wanted,
      );
      return Promise.resolve(info ? factsOf(info) : null);
    },
    holidays({ countryCode, start, end }) {
      const info = COUNTRIES.find((c) => c.code === countryCode.toUpperCase());
      const found: PublicHoliday[] = [];
      for (let year = Number(start.slice(0, 4)); info && year <= Number(end.slice(0, 4)); year++) {
        for (const [monthDay, name, localName] of info.holidays) {
          const date = `${year}-${monthDay}`;
          if (date >= start && date <= end) found.push({ date, name, ...(localName ? { localName } : {}) });
        }
      }
      return Promise.resolve(info ? found : null);
    },
    fx({ base, quote }) {
      const from = PER_EUR[base.toUpperCase()];
      const to = PER_EUR[quote.toUpperCase()];
      return Promise.resolve(
        from && to
          ? {
              base: base.toUpperCase(),
              quote: quote.toUpperCase(),
              rate: Number((to / from).toPrecision(6)),
              date: today(),
              provider: 'mock',
            }
          : null,
      );
    },
  };
}
