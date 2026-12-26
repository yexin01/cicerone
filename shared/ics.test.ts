import { describe, expect, it } from 'vitest';
import type { Itinerary, TripLogistics } from './schemas.ts';
import { act, trip } from './__fixtures__/builders.ts';
import { buildIcs, escapeIcsText, foldIcsLine } from './ics.ts';

const NOW = '2026-04-01T12:00:00.000Z';
const octets = (line: string) => new TextEncoder().encode(line).length;
const unfold = (ics: string) => ics.replace(/\r\n /g, '');
const lines = (ics: string) => unfold(ics).split('\r\n');
const values = (ics: string, property: string) =>
  lines(ics)
    .filter((l) => l.startsWith(`${property}:`) || l.startsWith(`${property};`))
    .map((l) => l.slice(l.indexOf(':') + 1));

const logistics = (
  arrival: Partial<TripLogistics['arrival']> = {},
  departure: Partial<TripLogistics['departure']> = {},
): TripLogistics => ({
  arrival: { type: 'train', location: '', time: '', ...arrival },
  departure: { type: 'flight', location: '', time: '', ...departure },
  accommodation: { name: '', address: '' },
});

describe('buildIcs', () => {
  it('matches the golden file of a small trip', () => {
    const itinerary = trip(
      [
        [
          act('uffizi', '09:00', {
            title: 'Uffizi Gallery',
            description: 'Renaissance art, in order',
            location: 'Piazzale degli Uffizi, 6',
            durationMinutes: 150,
            coordinates: { lat: 43.7678, lng: 11.2553 },
            tips: ['Book the 9:00 slot'],
            userNotes: 'Bring tickets; passports',
          }),
          act('dinner', '20:00', { title: 'Dinner', type: 'food', durationMinutes: 90 }),
        ],
      ],
      {
        timeZone: 'Europe/Rome',
        logistics: logistics({ location: 'Firenze SMN', time: '08:15', reference: 'FR 9612' }),
      },
    );

    const golden = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Cicerone//Trip Planner//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'NAME:Florence',
      'X-WR-CALNAME:Florence',
      'X-WR-TIMEZONE:Europe/Rome',
      'BEGIN:VTIMEZONE',
      'TZID:Europe/Rome',
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      'TZOFFSETFROM:+0200',
      'TZOFFSETTO:+0200',
      'END:STANDARD',
      'END:VTIMEZONE',
      'BEGIN:VEVENT',
      'UID:trip-1.arrival@cicerone',
      'DTSTAMP:20260401T120000Z',
      'DTSTART;TZID=Europe/Rome:20260504T081500',
      'DTEND;TZID=Europe/Rome:20260504T084500',
      'SUMMARY:Arrival by train (Firenze SMN)',
      'LOCATION:Firenze SMN',
      'DESCRIPTION:Reference: FR 9612',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:trip-1.uffizi@cicerone',
      'DTSTAMP:20260401T120000Z',
      'DTSTART;TZID=Europe/Rome:20260504T090000',
      'DTEND;TZID=Europe/Rome:20260504T113000',
      'SUMMARY:Uffizi Gallery',
      'LOCATION:Piazzale degli Uffizi\\, 6',
      'DESCRIPTION:Renaissance art\\, in order\\nTip: Book the 9:00 slot\\nNotes: Bri',
      ' ng tickets\\; passports\\nMap: https://www.google.com/maps/search/?api=1&que',
      ' ry=43.7678%2C11.2553',
      'GEO:43.767800;11.255300',
      'URL:https://www.google.com/maps/search/?api=1&query=43.7678%2C11.2553',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:trip-1.dinner@cicerone',
      'DTSTAMP:20260401T120000Z',
      'DTSTART;TZID=Europe/Rome:20260504T200000',
      'DTEND;TZID=Europe/Rome:20260504T213000',
      'SUMMARY:Dinner',
      'DESCRIPTION:Map: https://www.google.com/maps/search/?api=1&query=Dinner%2C+',
      ' Florence',
      'URL:https://www.google.com/maps/search/?api=1&query=Dinner%2C+Florence',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');

    expect(buildIcs(itinerary, { now: NOW })).toBe(golden);
  });

  const single = (
    overrides: Parameters<typeof act>[2] = {},
    extra: Partial<Itinerary> = {},
    date?: string,
  ) => {
    const itinerary = trip([[act('a', '09:00', overrides)]], extra);
    if (date) itinerary.days[0]!.date = date;
    return buildIcs(itinerary, { now: NOW });
  };

  it('ends every line with CRLF and never exceeds 75 octets', () => {
    const ics = single({
      title: 'Très long titre '.repeat(12),
      description: '長い説明。'.repeat(60) + '🍝'.repeat(40),
      location: 'x'.repeat(300),
    });
    expect(ics.endsWith('\r\n')).toBe(true);
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    for (const line of ics.split('\r\n')) expect(octets(line)).toBeLessThanOrEqual(75);
    expect(values(ics, 'LOCATION')[0]).toBe('x'.repeat(300));
    expect(values(ics, 'DESCRIPTION')[0]).toContain('🍝'.repeat(40));
  });

  it('takes the calendar name from the option, the title, then the destination', () => {
    expect(values(single(), 'X-WR-CALNAME')).toEqual(['Florence']);
    expect(values(single({}, { title: '', destination: 'Rome, Italy' }), 'X-WR-CALNAME')).toEqual([
      'Rome\\, Italy',
    ]);
    expect(values(buildIcs(trip([]), { calendarName: 'Spring; 2026' }), 'NAME')).toEqual(['Spring\\; 2026']);
  });

  it.each<[string, string, number, string, string]>([
    ['past midnight', '2026-05-04', 120, '20260504T230000', '20260505T010000'],
    ['exactly to midnight', '2026-05-04', 60, '20260504T230000', '20260505T000000'],
    ['over a month end', '2026-04-30', 90, '20260430T230000', '20260501T003000'],
    ['over new year', '2026-12-31', 90, '20261231T230000', '20270101T003000'],
    ['over several days', '2026-05-04', 2940, '20260504T230000', '20260507T000000'],
  ])('ends on the right day %s', (_label, date, durationMinutes, start, end) => {
    const ics = single({ time: '23:00', durationMinutes }, {}, date);
    expect(values(ics, 'DTSTART')).toEqual([start]);
    expect(values(ics, 'DTEND')).toEqual([end]);
  });

  it('puts a stop after midnight on the next date, as the rest of the app reads it', () => {
    const itinerary = trip(
      [
        [
          act('dinner', '21:00', { type: 'food', durationMinutes: 120 }),
          act('bar', '00:30', { type: 'nightlife', durationMinutes: 60 }),
        ],
        [act('early', '04:30', { durationMinutes: 30 }), act('museum', '10:00')],
      ],
      { startDate: '2026-05-04' },
    );
    expect(values(buildIcs(itinerary), 'DTSTART')).toEqual([
      '20260504T210000',
      '20260505T003000',
      // A small-hours stop before the day begins is an early start, not a late night.
      '20260505T043000',
      '20260505T100000',
    ]);
  });

  it('caps an absurd duration rather than writing a broken date', () => {
    expect(values(single({ durationMinutes: 1e12 }), 'DTEND')).toEqual(['20260603T090000']);
  });

  it('writes no end for a stop without duration', () => {
    const ics = single({ durationMinutes: 0 });
    expect(values(ics, 'DTSTART')).toEqual(['20260504T090000']);
    expect(ics).not.toContain('DTEND');
  });

  it.each([undefined, 'Nowhere/City', '+01:00'])('uses floating time when the zone is %s', (timeZone) => {
    const ics = single({}, timeZone ? { timeZone } : {});
    expect(ics).toContain('\r\nDTSTART:20260504T090000\r\n');
    expect(ics).not.toContain('TZID');
    expect(ics).not.toContain('VTIMEZONE');
  });

  it.each([
    ['Europe/Rome', '2026-10-24', 'STANDARD', '20261025T030000', '+0200', '+0100'],
    ['Europe/Rome', '2027-03-27', 'DAYLIGHT', '20270328T020000', '+0100', '+0200'],
    ['America/New_York', '2026-11-01', 'STANDARD', '20261101T020000', '-0400', '-0500'],
    ['Australia/Lord_Howe', '2026-10-03', 'DAYLIGHT', '20261004T020000', '+1030', '+1100'],
  ])('defines the clock change in %s around %s', (timeZone, date, kind, onset, from, to) => {
    const ics = single({}, { timeZone }, date);
    expect(ics).toContain(
      [`BEGIN:${kind}`, `DTSTART:${onset}`, `TZOFFSETFROM:${from}`, `TZOFFSETTO:${to}`, `END:${kind}`].join(
        '\r\n',
      ),
    );
    expect(ics).toContain(`DTSTART;TZID=${timeZone}:${date.replace(/-/g, '')}T090000`);
  });

  it('covers a change between the first and last day of a long trip', () => {
    const itinerary = trip([[act('a', '09:00')], [act('b', '09:00')]], { timeZone: 'Europe/Rome' });
    itinerary.days[0]!.date = '2026-02-01';
    itinerary.days[1]!.date = '2026-06-01';
    expect(buildIcs(itinerary)).toContain('DTSTART:20260329T020000');
  });

  it('covers a change between the start and the end of a very long stop', () => {
    expect(single({ durationMinutes: 20 * 1440 }, { timeZone: 'Europe/Rome' }, '2026-03-12')).toContain(
      'DTSTART:20260329T020000',
    );
  });

  it('writes a half-hour offset', () => {
    expect(single({}, { timeZone: 'Asia/Kolkata' })).toContain('TZOFFSETTO:+0530');
  });

  describe('a trip that goes from one time zone into another', () => {
    const LONDON = { lat: 51.5007, lng: -0.1246 };
    const PARIS = { lat: 48.8566, lng: 2.3522 };
    /** Everything east of 1.5 degrees is on French time. */
    const zoneAt = ({ lng }: { lng: number }) => (lng > 1.5 ? 'Europe/Paris' : 'Europe/London');
    const starts = (itinerary: Itinerary, opts = { zoneAt } as Parameters<typeof buildIcs>[1]) =>
      lines(buildIcs(itinerary, opts))
        .filter((l) => /^DTSTART(;TZID=[^:]+)?:2026/.test(l))
        .map((l) => l.slice('DTSTART'.length));
    const both = (extra: Partial<Itinerary> = {}) =>
      trip(
        [
          [act('tower', '10:00', { coordinates: LONDON })],
          [
            act('packing', '08:00', { coordinates: undefined }),
            act('louvre', '15:00', { coordinates: PARIS }),
            act('dinner', '19:30', { coordinates: undefined }),
          ],
        ],
        {
          timeZone: 'Europe/London',
          logistics: logistics({ time: '08:00' }, { time: '22:00' }),
          ...extra,
        },
      );

    it('gives each stop the clock of where it is', () => {
      const ics = buildIcs(both(), { zoneAt });
      expect(starts(both())).toEqual([
        ';TZID=Europe/London:20260504T080000',
        ';TZID=Europe/London:20260504T100000',
        ';TZID=Europe/London:20260505T080000',
        ';TZID=Europe/Paris:20260505T150000',
        ';TZID=Europe/Paris:20260505T193000',
        ';TZID=Europe/Paris:20260505T220000',
      ]);
      expect(values(ics, 'TZID')).toEqual(['Europe/London', 'Europe/Paris']);
      expect(values(ics, 'X-WR-TIMEZONE')).toEqual(['Europe/London']);
      expect(ics).toMatch(/DTEND;TZID=Europe\/Paris:20260505T16/);
    });

    it('knows the zones even when the trip does not, and does without when nobody does', () => {
      expect(starts(both({ timeZone: undefined }))[3]).toBe(';TZID=Europe/Paris:20260505T150000');
      expect(starts(both({ timeZone: undefined }), {})[3]).toBe(':20260505T150000');
      expect(starts(both(), { zoneAt: () => null })[3]).toBe(';TZID=Europe/London:20260505T150000');
      expect(starts(both(), { zoneAt: () => 'Etc/GMT-1' })[3]).toBe(';TZID=Europe/London:20260505T150000');
      expect(starts(both(), { zoneAt: () => 'Not/AZone' })[3]).toBe(';TZID=Europe/London:20260505T150000');
    });

    it('keeps the zone of the trip close to a border, and where the clocks agree', () => {
      const border = act('a', '09:00', { coordinates: { lat: 50.9, lng: 1.55 } });
      expect(starts(trip([[border]], { timeZone: 'Europe/London' }))).toEqual([
        ';TZID=Europe/London:20260504T090000',
      ]);
      const rome = act('a', '09:00', { coordinates: PARIS });
      expect(starts(trip([[rome]], { timeZone: 'Europe/Rome' }))).toEqual([
        ';TZID=Europe/Rome:20260504T090000',
      ]);
    });

    it('copes with the edges of the map', () => {
      const seen: number[] = [];
      const edge = act('a', '09:00', { coordinates: { lat: 89.99, lng: 180 } });
      buildIcs(trip([[edge]], { timeZone: 'Europe/Rome' }), {
        zoneAt: ({ lat, lng }) => (seen.push(lat, lng), 'Pacific/Auckland'),
      });
      expect(seen.length).toBe(10);
      for (const value of seen) expect(Math.abs(value)).toBeLessThanOrEqual(180);
    });
  });

  it('keeps UIDs stable when stops are retimed, reordered or moved', () => {
    const a = act('a', '09:00', { title: 'A' });
    const b = act('b', '11:00', { title: 'B' });
    const uids = (itinerary: Itinerary) => values(buildIcs(itinerary), 'UID').sort();
    const before = uids(trip([[a, b], []]));
    const after = uids(trip([[{ ...b, time: '08:00', title: 'B renamed' }], [a]]));
    expect(after).toEqual(before);
    expect(uids(trip([[a, b]], { id: 'trip-2' }))).not.toEqual(before);
  });

  it('keeps UIDs distinct and free of special characters', () => {
    const itinerary = trip(
      [
        [
          act('a b', '09:00'),
          act('a=20b', '10:00'),
          act('dup', '11:00'),
          act('dup', '12:00'),
          act('é@x', '13:00'),
        ],
      ],
      { id: 'trip\r\nX-INJECT:1' },
    );
    const uids = values(buildIcs(itinerary), 'UID');
    expect(new Set(uids).size).toBe(5);
    for (const uid of uids) expect(uid).toMatch(/^[\w.=~-]+@cicerone$/);
    expect(lines(buildIcs(itinerary)).some((l) => l.startsWith('X-INJECT'))).toBe(false);
  });

  it('does not let text break out of its property', () => {
    const ics = single({
      title: 'A\r\nBEGIN:VEVENT',
      location: 'B;C,D\\E',
      description: 'line 1\nline 2\u0007',
    });
    expect(lines(ics).filter((l) => l === 'BEGIN:VEVENT')).toHaveLength(1);
    expect(values(ics, 'SUMMARY')).toEqual(['A\\nBEGIN:VEVENT']);
    expect(values(ics, 'LOCATION')).toEqual(['B\\;C\\,D\\\\E']);
    expect(values(ics, 'DESCRIPTION')[0]).toMatch(/^line 1\\nline 2\\nMap: /);
  });

  it('takes DTSTAMP from the injected clock, else from the trip', () => {
    const stamp = (opts: { now?: string | Date }, extra: Partial<Itinerary> = {}) =>
      values(buildIcs(trip([[act('a', '09:00')]], extra), opts), 'DTSTAMP')[0];
    expect(stamp({ now: new Date(NOW) })).toBe('20260401T120000Z');
    expect(stamp({ now: '2026-04-01T14:00:00+02:00' })).toBe('20260401T120000Z');
    expect(stamp({}, { updatedAt: '2026-03-02T01:02:03Z' })).toBe('20260302T010203Z');
    expect(stamp({ now: 'garbage' }, { createdAt: '2026-03-01T00:00:00Z' })).toBe('20260301T000000Z');
    expect(stamp({})).toBe('19700101T000000Z');
  });

  it('adds arrival on the first day and departure on the last when their times are known', () => {
    const itinerary = trip([[act('a', '10:00')], [act('b', '10:00')]], {
      logistics: logistics(
        { time: '9:30 am' },
        {
          time: '18:00',
          location: 'PSA',
          address: 'Aeroporto di Pisa, Pisa',
          coordinates: { lat: 43.68, lng: 10.39 },
        },
      ),
    });
    const ics = buildIcs(itinerary);
    expect(values(ics, 'SUMMARY')).toEqual(['Arrival by train', 'a', 'b', 'Departure by flight (PSA)']);
    expect(values(ics, 'DTSTART')).toContain('20260504T093000');
    expect(values(ics, 'DTSTART')).toContain('20260505T180000');
    expect(values(ics, 'LOCATION')).toEqual(['Aeroporto di Pisa\\, Pisa']);
    expect(values(ics, 'GEO')).toEqual(['43.680000;10.390000']);
  });

  it('adds them from the trip dates when there are no days', () => {
    const ics = buildIcs(
      trip([], { durationDays: 3, logistics: logistics({ time: '10:00' }, { time: '11:00' }) }),
    );
    expect(values(ics, 'DTSTART')).toEqual(['20260504T100000', '20260506T110000']);
  });

  it.each(['', 'evening', '25:00'])('skips a transfer whose time is %j', (time) => {
    expect(buildIcs(trip([], { logistics: logistics({ time, location: 'X' }) }))).not.toContain('VEVENT');
  });

  it('leaves Google names and stored links out', () => {
    const ics = single({
      place: { provider: 'google', id: 'ChIJx', name: 'Google Name', address: 'Google Address' },
      googleMapsUrl: 'https://llm.example/x',
    });
    expect(unfold(ics)).not.toMatch(/Google Name|Google Address|llm\.example/);
    expect(values(single({ place: { provider: 'osm', id: 'o', address: 'Via Osm 1' } }), 'LOCATION')).toEqual(
      ['Via Osm 1'],
    );
  });

  it('copes with empty trips and impossible dates', () => {
    expect(lines(buildIcs(trip([])))).toContain('END:VCALENDAR');
    expect(buildIcs(trip([[]], { timeZone: 'Europe/Rome' }))).not.toContain('VTIMEZONE');
    expect(single({}, { timeZone: 'Europe/Rome' }, '2026-02-30')).not.toContain('VEVENT');
  });
});

describe('escapeIcsText', () => {
  it.each([
    ['a\\b', 'a\\\\b'],
    ['a;b,c', 'a\\;b\\,c'],
    ['a\r\nb\rc\nd', 'a\\nb\\nc\\nd'],
    ['tab\there', 'tab\there'],
    ['nul\u0000del\u007f', 'nuldel'],
    ['colon: "quotes"', 'colon: "quotes"'],
  ])('%j', (input, expected) => {
    expect(escapeIcsText(input)).toBe(expected);
  });
});

describe('foldIcsLine', () => {
  it('leaves a 75 octet line alone and folds the 76th octet', () => {
    expect(foldIcsLine('a'.repeat(75))).toBe('a'.repeat(75));
    expect(foldIcsLine('a'.repeat(76))).toBe(`${'a'.repeat(75)}\r\n a`);
    expect(foldIcsLine('a'.repeat(75 + 74 + 1))).toBe(`${'a'.repeat(75)}\r\n ${'a'.repeat(74)}\r\n a`);
  });

  it.each([
    ['two-byte', 'é'],
    ['three-byte', '€'],
    ['four-byte', '🍨'],
  ])('never splits a %s character', (_label, char) => {
    // Every alignment of the character against the boundary.
    for (let pad = 70; pad <= 76; pad++) {
      const line = 'a'.repeat(pad) + char.repeat(60);
      const folded = foldIcsLine(line);
      for (const part of folded.split('\r\n')) {
        expect(octets(part)).toBeLessThanOrEqual(75);
        expect(part).not.toMatch(/\p{Surrogate}/u);
      }
      expect(folded.replace(/\r\n /g, '')).toBe(line);
    }
  });
});
