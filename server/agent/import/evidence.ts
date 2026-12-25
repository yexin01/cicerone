/**
 * Is a date, time or code a model reports really written in the confirmation? Used to make sure a
 * booking import never states something the document does not.
 */
import { normalizeTime } from '../../../shared/engine/time.ts';
import { fold, squash } from './checks.ts';

// English, Italian, Spanish, French and German
const MONTHS = [
  'january gennaio enero janvier januar',
  'february febbraio febrero fevrier februar',
  'march marzo mars marz',
  'april aprile abril avril',
  'may maggio mayo mai',
  'june giugno junio juin juni',
  'july luglio julio juillet juli',
  'august agosto aout',
  'september settembre septiembre septembre',
  'october ottobre octubre octobre oktober',
  'november novembre noviembre',
  'december dicembre diciembre decembre dezember',
].map((names) => names.split(' '));

function monthOf(word: string): number | undefined {
  if (word.length < 3) return undefined;
  const found = MONTHS.flatMap((names, i) => (names.some((name) => name.startsWith(word)) ? [i + 1] : []));
  // "jui" could be June or July
  return found.length === 1 ? found[0] : undefined;
}

const fullYear = (year: string) => (year.length === 2 ? 2000 + Number(year) : Number(year));

const NUMERIC_DATE = /\b(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})\b/g;
const DAY_FIRST =
  /(?<!\d)(\d{1,2})(?:st|nd|rd|th|º|°|\.)?[ -]?(?:de |di )?([a-z]{3,10})(?![a-z])\.?(?:[ ,'-]{0,3}(\d{4}|\d{2})(?![\d:h]))?/g;
const MONTH_FIRST = /\b([a-z]{3,10})(?![a-z])\.? ?(\d{1,2})(?:st|nd|rd|th)?(?![\d:])(?:,? ?(\d{4}))?/g;

/** Every date the text writes, as YYYY-MM-DD. A date without a year counts only if a year appears. */
export function datesIn(text: string): Set<string> {
  const plain = text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();
  const found = new Set<string>();
  const years = new Set([...plain.matchAll(/(?<!\d)20\d{2}(?!\d)/g)].map((m) => Number(m[0])));
  const add = (year: number, month: number, day: number) => {
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 2000 && year < 2100) {
      found.add(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
    }
  };

  for (const [, a = '', b = '', c = ''] of plain.matchAll(NUMERIC_DATE)) {
    if (a.length === 4) add(Number(a), Number(b), Number(c));
    else if (c.length !== 1 && c.length !== 3) {
      // day first or month first: both readings are "written"
      add(fullYear(c), Number(b), Number(a));
      add(fullYear(c), Number(a), Number(b));
    }
  }
  const named = (day: string, word: string, year: string | undefined) => {
    const month = monthOf(word);
    if (!month) return;
    for (const y of year ? [fullYear(year)] : years) add(y, month, Number(day));
  };
  for (const [, day = '', word = '', year] of plain.matchAll(DAY_FIRST)) named(day, word, year);
  for (const [, word = '', day = '', year] of plain.matchAll(MONTH_FIRST)) named(day, word, year);
  return found;
}

const WRITTEN_TIME = /(?<![\d:.])\d{1,2}(?:[:.h]\d{2}(?: ?[ap]\.?m\.?)?| ?[ap]\.?m\.?)(?![\d])/gi;

/** Every time of day the text writes, as 24-hour HH:MM. */
export function timesIn(text: string): Set<string> {
  const found = new Set<string>();
  for (const [written] of text.matchAll(WRITTEN_TIME)) {
    const time = normalizeTime(written);
    if (time) found.add(time);
    // "17:30" can stand beside an "am"/"pm" word that belongs to something else
    const bare = normalizeTime(written.replace(/ ?[ap]\.?m\.?$/i, ''));
    if (bare) found.add(bare);
  }
  return found;
}

export interface Evidence {
  date(iso: string): boolean;
  time(hhmm: string): boolean;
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
  time: () => true,
  number: () => true,
  code: () => true,
  words: () => true,
};

export function evidenceIn(text: string): Evidence {
  const dates = datesIn(text);
  const times = timesIn(text);
  const squashed = squash(text);
  const words = new Set(fold(text).split(' '));
  const codes = new Set(text.match(/(?<![A-Za-z])[A-Z]{3}(?![A-Za-z])/g) ?? []);
  return {
    date: (iso) => dates.has(iso),
    time: (hhmm) => times.has(hhmm),
    number: (value) => squashed.includes(squash(value)),
    code: (value) => codes.has(value),
    words(value) {
      if (squashed.includes(squash(value))) return true;
      const own = fold(value).split(' ').filter(Boolean);
      const present = own.filter((word) => words.has(word)).length;
      return own.length >= 3 && present / own.length >= 0.75;
    },
  };
}
