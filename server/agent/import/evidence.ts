/**
 * Is a date, time or code a model reports really written in the confirmation? Used to make sure a
 * booking import never states something the document does not.
 */
import { diffDays, formatTime, isValidDate } from '../../../shared/engine/time.ts';
import { fold, squash } from './checks.ts';

/* Dates ----------------------------------------------------------------------------------------- */

/** Languages that write a date as a number and the name of a month. */
const LANGUAGES = 'en it es fr de pt nl da nb sv fi pl cs sk hu ro hr sl bg el tr ru uk ca et lv lt id'.split(
  ' ',
);

const plainWords = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replaceAll('ı', 'i')
    .replace(/\s+/g, ' ');

/** What a language calls its months, alone and in a date, in full and cut short. */
function monthNames(language: string): string[][] {
  const formats = (['long', 'short'] as const).flatMap((month) =>
    [{ month }, { month, day: 'numeric' as const }].map(
      (options) => new Intl.DateTimeFormat(language, { ...options, timeZone: 'UTC' }),
    ),
  );
  return Array.from({ length: 12 }, (_, i) =>
    formats.map((format) => {
      const part = format.formatToParts(Date.UTC(2027, i, 15)).find(({ type }) => type === 'month');
      return plainWords(part?.value ?? '').replace(/\.$/, '');
    }),
  );
}

let calendars: string[][][] | undefined;

/** The months a word can be. One that could be two of them ("jui") is neither. */
function monthsOf(word: string): number[] {
  calendars ??= LANGUAGES.map(monthNames);
  // airlines write "05MRZ27" for the German März
  if (word === 'mrz') return [3];
  const found = calendars.flatMap((months) => {
    const exact = months.findIndex((names) => names.includes(word));
    if (exact !== -1) return [exact + 1];
    const begun = months.flatMap((names, i) => (names.some((name) => name.startsWith(word)) ? [i + 1] : []));
    return begun.length === 1 ? begun : [];
  });
  return [...new Set(found)];
}

/** A day as a document writes it. */
interface Written {
  month: number;
  day: number;
  /** Absent when the document leaves it out. */
  year?: number;
  /** The figures it stands in, when they can be read day first or month first. */
  figures?: string;
}

const iso = (year: number, { month, day }: Written) =>
  `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

const fullYear = (year: string) => (year.length === 2 ? 2000 + Number(year) : Number(year));

/** The year is only looked at: in "6 Apr 12 Apr" it is the next day. */
const DAY_FIRST =
  /(?<!\d)(\d{1,2})(?:st|nd|rd|th|er|o|\.)?[ /-]?(?:de |di |of |d['’])?(\p{L}{3,13})(?!\p{L})\.?(?=(?:[ ,'’/-]{0,3}(?:de )?(20\d{2}|\d{2})(?![\d:h]|\.\d))?)/gu;
const MONTH_FIRST =
  /(?<!\p{L})(\p{L}{3,13})(?!\p{L})\.? ?(\d{1,2})(?:st|nd|rd|th)?(?![\d:]|\.\d)(?: ?[-–—] ?(\d{1,2})(?![\d:]|\.\d))?(?:,? ?(20\d{2}))?/gu;
/** The first day of "6-12 April" or "Mo 6. bis So 12.4.2027", which leaves its month out. */
const RANGE_START = /(?<![\d./:])(\d{1,2})\.? ?(?:[-–—]|to|bis|al?|au) ?(?:\p{L}{2,10}[.,]{0,2} )?$/u;
const YEAR_FIRST = /(?<!\d)(20\d{2})([./-]) ?(\d{1,2})\2 ?(\d{1,2})(?!\d)/g;
/** Without a year it is a date when a dot ends it or a range goes on: "28.12. - 2.1.2027". */
const IN_FIGURES =
  /(?<![\d:]|\d[./])(\d{1,2})([./-]) ?(\d{1,2})(?:\2 ?(20\d{2}|\d{2})(?![\d:h]|\.\d)|\.(?!\d)|(?= ?[-–—] ?\d{1,2}[./]\d))/g;
const EAST_ASIAN = /(?:(\d{4}) ?[年년] ?)?(\d{1,2}) ?[月월] ?(\d{1,2}) ?[日일]/g;

function readDates(source: string): Written[] {
  const text = plainWords(source);
  const written: Written[] = [];
  /** The day, and the one before it that shares its month. */
  const daysAt = (index: number, day: string | undefined) => [
    RANGE_START.exec(text.slice(Math.max(0, index - 20), index))?.[1],
    day,
  ];
  const add = (days: readonly (string | undefined)[], month: number, year = '', figures?: string) => {
    for (const day of days) {
      if (!day) continue;
      const date = { month, day: Number(day), ...(figures ? { figures } : {}) };
      if (year) written.push({ ...date, year: fullYear(year) });
      // two figures behind a month may be anything: "5 April 10 guests"
      if (year.length !== 4) written.push(date);
    }
  };
  for (const { index, 1: day, 2: word = '', 3: year } of text.matchAll(DAY_FIRST)) {
    for (const month of monthsOf(word)) add(daysAt(index, day), month, year);
  }
  for (const [, word = '', day, end, year] of text.matchAll(MONTH_FIRST)) {
    for (const month of monthsOf(word)) add([day, end], month, year);
  }
  for (const [, year, , month, day] of text.matchAll(YEAR_FIRST)) add([day], Number(month), year);
  // taken apart like the text above, the Korean words would not match
  for (const [, year, month, day] of source.normalize('NFKC').matchAll(EAST_ASIAN)) {
    add([day], Number(month), year);
  }

  const dates = [...text.matchAll(IN_FIGURES)].map((found) => {
    const [figures, a, mark, b, year] = found;
    const { index } = found;
    return {
      index,
      figures,
      a: Number(a),
      b: Number(b),
      dots: mark === '.',
      year: year && `20${year.slice(-2)}`,
    };
  });
  // with dots the day goes first everywhere; otherwise a document writes all its dates the same way
  const dayFirst = dates.some(({ a, b }) => a > 12 && b <= 12);
  const monthFirst = dates.some(({ a, b, dots }) => b > 12 && a <= 12 && !dots);
  for (const { index, figures, a, b, dots, year } of dates) {
    const isDayFirst = b <= 12 && (dots || a === b || a > 12 || dayFirst || !monthFirst);
    const isMonthFirst = a <= 12 && !dots && a !== b && (b > 12 || monthFirst || !dayFirst);
    const open = isDayFirst && isMonthFirst ? figures : undefined;
    if (isDayFirst) add(daysAt(index, String(a)), b, year, open);
    if (isMonthFirst) add([String(b)], a, year, open);
  }
  return written;
}

const yearsIn = (text: string) => [
  ...new Set(Array.from(text.matchAll(/(?<!\d)20\d{2}(?!\d)/g), ([year]) => Number(year))),
];

/** Every date the text writes, as YYYY-MM-DD. A date without a year counts only if a year appears. */
export function datesIn(text: string): Set<string> {
  const years = yearsIn(text);
  const dates = readDates(text).flatMap((date) =>
    (date.year ? [date.year] : years).map((year) => iso(year, date)),
  );
  return new Set(dates.filter((date) => date.startsWith('20') && isValidDate(date)));
}

/* Times ----------------------------------------------------------------------------------------- */

/** American tickets print "8:10p" without the m. */
const CLOCK =
  /(?<![\d:.])(\d{1,2})(?:(?:[:.]| ?h ?| uhr )([0-5]\d)(?!\d)(?: ?([ap])\.? ?m\b\.?|([ap])(?![\p{L}\d]))?| ?([ap])\.? ?m\b\.?| ?(?:h|uhr)(?![\p{L}\d]))/giu;
/** "10時30分", "9시 30분", "3点": hours and minutes in words. "2時間" is how long it takes. */
const EAST_ASIAN_CLOCK = /(\d{1,2}) ?[時时點点시](?![間间간])(?: ?(\d{1,2}) ?[分분])?/g;
/** The half of the day stands in front: "午後3時15分", "下午 2:05", "오후 9시". */
const AFTERNOON = /(?:午後|下午|오후) ?$/;
/** "08:10+1", "8:10 am (+1 day)"; but not the start of a phone number. */
const DAYS_LATER = /^ ?(?:uhr|h)?\.? ?\(?(?:[dtj] ?)?\+ ?([1-3])(?![\d:]| ?\(?\d{3})/i;

/** Every time of day the text writes, as 24-hour HH:MM, with the days it is marked to be later. */
function readTimes(source: string): { time: string; later: number }[] {
  const text = source
    .normalize('NFKC')
    .replace(
      EAST_ASIAN_CLOCK,
      (_, hour: string, minute: string = '0') => `${hour}:${minute.padStart(2, '0')}`,
    )
    .replace(/\s+/g, ' ');
  return Array.from(text.matchAll(CLOCK)).flatMap(
    ({ index, 0: { length }, 1: hour, 2: minute, 3: a, 4: short, 5: b }) => {
      const later = Number(DAYS_LATER.exec(text.slice(index + length, index + length + 16))?.[1] ?? 0);
      const half =
        (a ?? short ?? b)?.toLowerCase() ??
        (AFTERNOON.test(text.slice(Math.max(0, index - 3), index)) ? 'p' : undefined);
      const [h, m] = [Number(hour), Number(minute ?? 0)];
      const onDial = h >= 1 && h <= 12;
      const hours = [
        ...(half && onDial ? [(h % 12) + (half === 'p' ? 12 : 0)] : []),
        // "am" is a word in German: "12:10 am Flughafen"
        ...(half === 'p' && onDial ? [] : [h]),
      ];
      return hours.filter((h) => h < 24).map((h) => ({ time: formatTime(h * 60 + m), later }));
    },
  );
}

/** Every time of day the text writes, as 24-hour HH:MM. */
export const timesIn = (text: string): Set<string> => new Set(readTimes(text).map(({ time }) => time));

/* The document ---------------------------------------------------------------------------------- */

export interface Evidence {
  /** A date; one printed without its year has to be near today. */
  date(iso: string): boolean;
  /** The figures a date stands in, when they can be read day first or month first: "03/04/2027". */
  twoWays(iso: string): string | undefined;
  time(hhmm: string): boolean;
  /** How many days later a time is marked to be ("08:10+1"); 0 is among them where it has no mark. */
  daysLater(hhmm: string): ReadonlySet<number>;
  /** A booking or flight number: its letters and digits in order. */
  number(value: string): boolean;
  /** A three letter airport or station code, standing alone. */
  code(value: string): boolean;
  /** A name or address: written as is, or most of its words are. */
  words(value: string): boolean;
}

/** With an attachment the model reads what code cannot, so only formats can be checked. */
export const TRUSTING: Evidence = {
  date: () => true,
  twoWays: () => undefined,
  time: () => true,
  daysLater: () => new Set(),
  number: () => true,
  code: () => true,
  words: () => true,
};

/** Hardly anyone books further ahead, and a trip that has begun is still imported. */
const [AHEAD_DAYS, PASSED_DAYS] = [330, 60];

export function evidenceIn(text: string, today: string): Evidence {
  const dates = readDates(text);
  const years = yearsIn(text);
  const times = readTimes(text);
  const squashed = squash(text);
  // tickets print "AZ0611" for AZ 611
  const unpadded = squash(
    text.replace(/(?<![\p{L}\d])([A-Z][A-Z\d]|\d[A-Z]) ?0{1,3}(?=[1-9]\d{0,3}(?!\d))/gu, '$1'),
  );
  const words = new Set(fold(text).split(' '));
  const codes = new Set(text.match(/(?<![A-Za-z])[A-Z]{3}(?![A-Za-z])/g) ?? []);

  const writtenFor = (claimed: string) => {
    const [year = 0, month, day] = claimed.split('-').map(Number);
    const ahead = diffDays(today, claimed);
    const isLikely = years.includes(year) || (ahead <= AHEAD_DAYS && ahead >= -PASSED_DAYS);
    return dates.filter((d) => d.month === month && d.day === day && (d.year ? d.year === year : isLikely));
  };
  return {
    date: (claimed) => writtenFor(claimed).length > 0,
    twoWays(claimed) {
      const written = writtenFor(claimed);
      return written.every(({ figures }) => figures) ? written[0]?.figures : undefined;
    },
    time: (hhmm) => times.some(({ time }) => time === hhmm),
    daysLater: (hhmm) => new Set(times.flatMap(({ time, later }) => (time === hhmm ? [later] : []))),
    number: (value) => squashed.includes(squash(value)) || unpadded.includes(squash(value)),
    code: (value) => codes.has(value),
    words(value) {
      if (squashed.includes(squash(value))) return true;
      const own = fold(value).split(' ').filter(Boolean);
      const present = own.filter((word) => words.has(word)).length;
      return own.length >= 3 && present / own.length >= 0.75;
    },
  };
}
