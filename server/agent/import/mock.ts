/** Canned extraction for demo mode: gazetteer names and list items, and simple booking patterns. */
import type { ImportBookingResponse } from '../../../shared/api.ts';
import type { ActivityType } from '../../../shared/schemas.ts';
import { findCityInText, normalizeText } from '../../providers/geocoding/cities.ts';
import type { MockHandlers, MockLlmContext } from '../../providers/llm/mock.ts';
import { DEMO_PLACES, type DemoPlace } from '../../providers/places/gazetteer.ts';

/** The text between the fence tags of the prompt. */
function fencedText(ctx: MockLlmContext): string {
  return /<src-[0-9a-f]+[^>]*>\n([\s\S]*)\n<\/src-[0-9a-f]+>/.exec(ctx.lastUserText)?.[1] ?? '';
}

const category = (place: DemoPlace): ActivityType =>
  place.types.includes('food') ? 'food' : place.types.includes('park') ? 'nature' : 'culture';

const cityName = (key: string) => findCityInText(key)?.name;

/** Short lines that look like a list of names: "1. Bar Luce - great coffee". */
function listItems(text: string) {
  return text.split('\n').flatMap((line) => {
    const match = /^\s*(?:[-*•]|\d+[.)])\s*([^:–—]{3,80}?)(?:\s*(?:[:–—]|\s-\s)\s*(.+))?$/.exec(line);
    return match?.[1] ? [{ name: match[1].trim(), note: match[2]?.trim() }] : [];
  });
}

function extraction(ctx: MockLlmContext) {
  const hasImage = ctx.messages.some((m) => (m.images?.length ?? 0) > 0);
  const text = fencedText(ctx);
  const plain = ` ${normalizeText(text)} `;
  let places = DEMO_PLACES.filter((p) => plain.includes(normalizeText(p.name))).map((p) => ({
    name: p.name,
    note: p.blurb,
    category: category(p),
    city: cityName(p.city),
  }));
  const city = findCityInText(text);

  if (places.length === 0) {
    places = listItems(text).map(({ name, note }) => ({
      name,
      note: note ?? 'From your notes.',
      category: 'culture',
      city: city?.name,
    }));
  }
  if (places.length === 0 && hasImage) {
    places = DEMO_PLACES.filter((p) => p.city === (city?.key ?? 'rome'))
      .slice(0, 2)
      .map((p) => ({ name: p.name, note: p.blurb, category: category(p), city: cityName(p.city) }));
  }

  const where = city?.name ?? places[0]?.city;
  const firstLine =
    text
      .split('\n')
      .find((line) => line.trim())
      ?.trim() ?? '';
  return {
    possibleName: hasImage ? 'Saved screenshot' : firstLine.replace(/:$/, '').slice(0, 80) || 'Saved notes',
    summary: where
      ? `${places.length} places to consider in ${where}.`
      : `${places.length} places found in what you saved.`,
    tags: [...new Set([...(where ? [where] : []), ...places.flatMap((p) => p.category ?? [])])],
    places: places.slice(0, 15),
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

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function dates(text: string): string[] {
  const iso = text.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [];
  const written = [...text.matchAll(/\b(\d{1,2})\s+([A-Z][a-z]{2,8})\.?\s+(\d{4})\b/g)].flatMap(
    ([, day = '', month = '', year = '']) => {
      const index = MONTHS.indexOf(month.slice(0, 3).toLowerCase());
      return index < 0 ? [] : [`${year}-${String(index + 1).padStart(2, '0')}-${day.padStart(2, '0')}`];
    },
  );
  return [...new Set([...iso, ...written])].sort();
}

function booking(ctx: MockLlmContext): ImportBookingResponse {
  const text = fencedText(ctx);
  const isFlight = /\bflight\b|\bboarding\b|\bairport\b/i.test(text);
  const isTrain = !isFlight && /\btrain\b|\brail\b/i.test(text);
  const isBus = !isFlight && !isTrain && /\bbus\b|\bcoach\b/i.test(text);
  const isRental = /car (?:rental|hire)/i.test(text);
  const isHotel = /\bhotel\b|\bcheck-?in\b|\bhostel\b|\bapartment\b/i.test(text);
  const isActivity = /\btour\b|\badmission\b|\btickets?\b/i.test(text);
  let transport: 'flight' | 'train' | 'bus' | undefined;
  if (isFlight) transport = 'flight';
  else if (isTrain) transport = 'train';
  else if (isBus) transport = 'bus';

  const found: string[] = [];
  const logistics: ImportBookingResponse['logistics'] = {};
  let destination: string | undefined;

  if (transport) {
    const numbers = [...text.matchAll(/\b([A-Z]{2}\s?\d{2,4})\b/g)].map((m) => m[1] ?? '');
    const times = text.match(/\b(?:[01]\d|2[0-3]):[0-5]\d\b/g) ?? [];
    const routes = [...text.matchAll(/\b([A-Z]{3})\s*(?:->|→|–|-|to)\s*([A-Z]{3})\b/g)];
    const [outbound, inbound] = routes;
    destination = outbound?.[2] ? AIRPORTS[outbound[2]] : undefined;
    logistics.arrival = {
      type: transport,
      location: outbound?.[2] ?? '',
      // a confirmation lists departure then arrival for each leg
      time: times[1] ?? times[0] ?? '',
      reference: numbers[0],
    };
    found.push(`Arrival by ${transport}${numbers[0] ? ` ${numbers[0]}` : ''}`);
    if (inbound || numbers[1]) {
      logistics.departure = {
        type: transport,
        location: inbound?.[1] ?? '',
        time: times[2] ?? '',
        reference: numbers[1],
      };
      found.push(`Departure by ${transport}${numbers[1] ? ` ${numbers[1]}` : ''}`);
    }
  }

  if (isHotel) {
    const name =
      /\b(Hotel(?: [A-Z][\p{L}'’]+)+|(?:[A-Z][\p{L}'’]+ )+(?:Hotel|Hostel))\b/u.exec(text)?.[1] ?? '';
    const address = /address:\s*(.+)/i.exec(text)?.[1]?.trim() ?? '';
    if (name || address) {
      logistics.accommodation = { name, address };
      found.push(`Stay${name ? ` at ${name}` : ''}`);
    }
  }

  const when = dates(text);
  if (when.length > 0) found.push(`Dates ${when[0]}${when.length > 1 ? ` to ${when.at(-1)}` : ''}`);
  const people = /(\d+)\s*(?:passengers?|guests?|adults?|travell?ers?)/i.exec(text)?.[1];

  const kinds: ImportBookingResponse['kind'][] = [];
  if (transport) kinds.push(transport);
  if (isHotel) kinds.push('hotel');
  if (isRental) kinds.push('rental');
  return {
    logistics,
    destination: destination ?? findCityInText(text)?.name,
    startDate: when[0],
    endDate: when.length > 1 ? when.at(-1) : undefined,
    travelers: people && Number(people) > 0 ? Number(people) : undefined,
    kind: kinds.length > 1 ? 'mixed' : (kinds[0] ?? (isActivity ? 'activity' : 'unknown')),
    found,
  };
}

export const mockHandlers: MockHandlers = {
  object: {
    'import.extract': extraction,
    'import.booking': booking,
  },
};
