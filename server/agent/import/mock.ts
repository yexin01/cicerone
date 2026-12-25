/**
 * Canned extraction for demo mode: gazetteer names and list items, and simple booking patterns.
 * It reads only what the request carries, so demo results follow from what the traveler pasted and
 * match the mock web page and the mock gazetteer.
 */
import type { ActivityType } from '../../../shared/schemas.ts';
import { findCityInText, normalizeText } from '../../providers/geocoding/cities.ts';
import type { MockHandlers, MockLlmContext } from '../../providers/llm/mock.ts';
import { DEMO_PLACES, type DemoPlace } from '../../providers/places/gazetteer.ts';
import { datesIn, timesIn } from './evidence.ts';

/** The text between the fence tags of the prompt. */
function fencedText(ctx: MockLlmContext): string {
  return /<src-[0-9a-f]+[^>]*>\n([\s\S]*)\n<\/src-[0-9a-f]+>/.exec(ctx.lastUserText)?.[1] ?? '';
}

const category = (place: DemoPlace): ActivityType =>
  place.types.includes('food') ? 'food' : place.types.includes('park') ? 'nature' : 'culture';

const cityName = (key: string) => findCityInText(key)?.name;

const demoEntry = (place: DemoPlace) => ({
  name: place.name,
  note: place.blurb,
  category: category(place),
  city: cityName(place.city),
  quote: place.name,
});

/** Short lines that look like a list of names: "1. Bar Luce - great coffee". */
function listItems(text: string) {
  return text.split('\n').flatMap((raw) => {
    // one space at a time and short lines only: the pattern is slow on long runs of blanks
    const line = raw.replace(/\s+/g, ' ').trim();
    if (line.length > 300) return [];
    const match = /^(?:[-*•]|\d+[.)]) ?([^:–—]{3,80}?)(?: ?(?:[:–—]| - ) ?(.+))?$/.exec(line);
    return match?.[1] ? [{ name: match[1].trim(), note: match[2]?.trim(), quote: line.trim() }] : [];
  });
}

/** Two or more capitalised words, joined or not by "da", "degli", "of" and the like. */
const PROPER_NAME =
  /(?<![\p{L}'’])\p{Lu}[\p{L}'’]*(?:[ ](?:(?:da|de|di|del|degli|della|delle|al|alla|la|le|il|of|the|du|des)[ ])*\p{Lu}[\p{L}'’]*)+/gu;

/** Names written in a sentence: "Lunch at Trattoria Da Enzo, then Giardino degli Aranci". */
function namesInProse(text: string) {
  const names = [...new Set(text.match(PROPER_NAME) ?? [])].filter((name) => !findCityInText(name));
  return names.map((name) => ({ name, note: undefined, quote: name }));
}

function extraction(ctx: MockLlmContext) {
  const text = fencedText(ctx);
  const plain = ` ${normalizeText(text)} `;
  const city = findCityInText(text);

  let places = DEMO_PLACES.filter((p) => plain.includes(normalizeText(p.name))).map(demoEntry);
  if (places.length === 0) {
    const listed = listItems(text);
    places = (listed.length > 0 ? listed : namesInProse(text)).map(({ name, note, quote }) => ({
      name,
      note: note ?? 'From your notes.',
      category: 'culture' as const,
      city: city?.name,
      quote,
    }));
  }

  const where = city?.name ?? places[0]?.city;
  const firstLine =
    text
      .split('\n')
      .find((line) => line.trim())
      ?.trim() ?? '';
  return {
    possibleName: firstLine.replace(/[:.]$/, '').slice(0, 80) || 'Saved notes',
    summary: where
      ? `${places.length} places to consider in ${where}.`
      : `${places.length} places found in what you saved.`,
    tags: [...new Set([...(where ? [where] : []), ...places.flatMap((p) => p.category ?? [])])],
    places: places.slice(0, 15),
    contentRead: true,
  };
}

/** A demo picture "shows" two places of the city its file name mentions. */
function picture(ctx: MockLlmContext) {
  const city = findCityInText(fencedText(ctx));
  const places = DEMO_PLACES.filter((p) => p.city === (city?.key ?? 'rome'))
    .slice(0, 2)
    .map(demoEntry);
  return {
    possibleName: 'Saved screenshot',
    summary: `${places.length} places in ${city?.name ?? 'Rome'} from your picture.`,
    tags: [city?.name ?? 'Rome'],
    places,
  };
}

const AIRPORTS: Record<string, string> = {
  FCO: 'Rome',
  CIA: 'Rome',
  LIS: 'Lisbon',
  HND: 'Tokyo',
  NRT: 'Tokyo',
  CDG: 'Paris',
  ORY: 'Paris',
  LHR: 'London',
  LGW: 'London',
  BCN: 'Barcelona',
  JFK: 'New York',
};

/** The words that follow a keyword, up to the next clause: "Check-in 5 March, check-out …". */
function after(text: string, keyword: RegExp): string {
  const match = keyword.exec(text);
  if (!match) return '';
  const rest = text.slice(match.index + match[0].length, match.index + match[0].length + 60);
  return rest.split(/[\n;]|,(?=\s*(?:check|arriv|depart))|\.\s/i)[0] ?? '';
}

/** The date written in one clause. A date without a year takes the year the document mentions. */
function dateAfter(text: string, keyword: RegExp): string | undefined {
  const years = text.match(/(?<!\d)20\d{2}(?!\d)/g) ?? [];
  const [date] = datesIn(`${after(text, keyword)}\n${years.join(' ')}`);
  return date;
}

/** An address ends where the booking turns to its dates. */
function beforeDates(line = ''): string {
  return (
    line.split(/[,;]?\s*\b(?:check[- ]?(?:in|out)|arriv(?:al|es|ing)|depart(?:ure|s|ing)?)\b/i)[0] ?? ''
  ).trim();
}

function booking(ctx: MockLlmContext) {
  const text = fencedText(ctx);
  const isFlight = /\bflight\b|\bboarding\b|\bairport\b|\bairways\b|\bairlines\b/i.test(text);
  const isTrain = !isFlight && /\btrain\b|\brail\b/i.test(text);
  const isBus = !isFlight && !isTrain && /\bbus\b|\bcoach\b/i.test(text);
  const mode = isFlight ? 'flight' : isTrain ? 'train' : isBus ? 'bus' : undefined;
  const dates = [...datesIn(text)].sort();
  const times = [...timesIn(text)];

  const numbers = [...text.matchAll(/\b([A-Z]{2}\s?\d{2,4})\b/g)].map((m) => m[1] ?? '');
  const written = [...text.matchAll(/\b([A-Z]{3})\s*(?:->|→|–|-|to)\s*([A-Z]{3})\b/g)].map((m) => [
    m[1],
    m[2],
  ]);
  // confirmations often name each airport on its own line, as in "Rome (FCO)"
  const codes = [...text.matchAll(/\(([A-Z]{3})\)/g)].map((m) => m[1]);
  // "departs JFK 2027-03-04 18:00, arrives FCO 2027-03-05 08:05"
  const departing = /\b[Dd]epart(?:s|ing|ure)?(?: from)?:? ([A-Z]{3})\b/.exec(text)?.[1];
  const arriving = /\b[Aa]rriv(?:es|ing|al)?(?: at| in)?:? ([A-Z]{3})\b/.exec(text)?.[1];
  const named = departing && arriving ? [[departing, arriving]] : [];
  const bracketed = codes.length < 2 ? [] : [[codes[0], codes[1]]];
  const routes = written.length > 0 ? written : bracketed.length > 0 ? bracketed : named;
  const depart = /\bdepart(?:s|ing|ure)?\b:?/i;
  const arrive = /\barriv(?:es|ing|al)?\b:?/i;
  const segments = mode
    ? (routes.length > 0 ? routes : [undefined]).map((route, i) => ({
        mode,
        number: numbers[i],
        fromCode: route?.[0],
        fromCity: AIRPORTS[route?.[0] ?? ''],
        toCode: route?.[1],
        toCity: AIRPORTS[route?.[1] ?? ''],
        departDate: (i === 0 ? dateAfter(text, depart) : undefined) ?? (i === 0 ? dates[0] : dates.at(-1)),
        departTime: times[i * 2],
        arriveDate: i === 0 ? dateAfter(text, arrive) : undefined,
        arriveTime: times[i * 2 + 1],
      }))
    : [];

  const hotel = /\b(Hotel(?: [A-Z][\p{L}'’]+){1,6}|(?:[A-Z][\p{L}'’]+ ){1,6}(?:Hotel|Hostel))\b/u.exec(
    text,
  )?.[1];
  // either an "Address:" line, or what follows the hotel's name in its sentence if it holds a number
  const at = hotel ? text.indexOf(`${hotel}, `) : -1;
  const trailing =
    at < 0 ? '' : beforeDates(text.slice(at + (hotel ?? '').length + 2).split(/\n|\.\s|\.$/)[0]);
  const labelled = beforeDates(/address:\s*(.+)/i.exec(text)?.[1]);
  const address = labelled || (/\d/.test(trailing) ? trailing : undefined);
  const stays =
    hotel || address
      ? [
          {
            name: hotel,
            address,
            city: findCityInText(text)?.name,
            checkInDate: dateAfter(text, /\bcheck[- ]?in\b:?/i) ?? dates[0],
            checkOutDate:
              dateAfter(text, /\bcheck[- ]?out\b:?/i) ?? (dates.length > 1 ? dates.at(-1) : undefined),
          },
        ]
      : [];
  const rentals = /car (?:rental|hire)/i.test(text)
    ? [{ pickupDate: dates[0], dropoffDate: dates.at(-1) }]
    : [];
  const activities =
    !mode && !hotel && /\btour\b|\badmission\b|\btickets?\b/i.test(text)
      ? [{ name: text.split('\n')[0]?.slice(0, 80) ?? '', date: dates[0], time: times[0] }]
      : [];
  const people = /(?<!\d)(\d{1,3})\s*(?:passengers?|guests?|adults?|travell?ers?)/i.exec(text)?.[1];

  return {
    segments,
    stays,
    rentals,
    activities,
    travelers: people ? Number(people) : undefined,
    destinationCity: findCityInText(text)?.name,
  };
}

export const mockHandlers: MockHandlers = {
  object: {
    'import.extract': extraction,
    'import.image': picture,
    'import.booking': booking,
  },
};
