/**
 * Eid al-Fitr and Eid al-Adha. The holiday service leaves them out for most countries, although few
 * holidays close more doors. The dates come from the Umm al-Qura calendar; a country that waits for
 * the new moon to be seen can be a day earlier or later, so the names say that they are expected.
 */
import { addDays } from '../../../shared/engine/time.ts';
import type { PublicHoliday } from '../../types.ts';

const NAMES = { fitr: 'Eid al-Fitr (expected date)', adha: 'Eid al-Adha (expected date)' };
/** Whether the service lists the festival after all, under one of the names it uses. */
const LISTED = { fitr: /fitr|ramadh?an/i, adha: /adha|sacrifice/i };

/** Several days off in most Muslim-majority countries; one public holiday in the others. */
const LONG = new Set(
  (
    'AE AF AZ BD BH BN DZ EG EH ID IQ IR JO KM KW LB LY MA MR MV MY NE NG OM PK PS QA SA SD SO SY TD TN ' +
    'TR YE'
  ).split(' '),
);
const ONE_DAY = new Set(
  'AL BF BJ CI CM DJ ET GH GM GN IN KE KG LK ML PH SG SL SN TG TJ TM TZ UG UZ XK'.split(' '),
);
const LONG_DAYS = 3;
/** Nobody asks for more than a trip and its margins. */
const MAX_DAYS = 100;

const HIJRI = new Intl.DateTimeFormat('en-US-u-ca-islamic-umalqura-nu-latn', {
  month: 'numeric',
  day: 'numeric',
  timeZone: 'UTC',
});

function festivalOn(date: string, length: number): keyof typeof NAMES | undefined {
  const parts = HIJRI.formatToParts(new Date(`${date}T12:00:00Z`));
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const [month, day] = [read('month'), read('day')];
  if (month === 10 && day <= length) return 'fitr';
  if (month === 12 && day >= 10 && day < 10 + length) return 'adha';
  return undefined;
}

/** The days of both festivals in an inclusive range, without those `listed` already has. */
export function eidDays(
  countryCode: string,
  start: string,
  end: string,
  listed: readonly PublicHoliday[] = [],
): PublicHoliday[] {
  const length = LONG.has(countryCode) ? LONG_DAYS : ONE_DAY.has(countryCode) ? 1 : 0;
  const found: PublicHoliday[] = [];
  let date = start;
  for (let i = 0; length > 0 && date <= end && i < MAX_DAYS; i++) {
    const festival = festivalOn(date, length);
    if (festival && !listed.some(({ name }) => LISTED[festival].test(name))) {
      found.push({ date, name: NAMES[festival] });
    }
    date = addDays(date, 1);
  }
  return found;
}
