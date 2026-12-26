import lzString from 'lz-string';
import { describe, expect, it, vi } from 'vitest';
import { isForTheEvening } from './engine/schedule.ts';
import { ItinerarySchema } from './schemas.ts';
import type { Activity, Itinerary, TripLogistics } from './schemas.ts';
import { act, leg, option, random, trip } from './__fixtures__/builders.ts';
import {
  MAX_SHARE_JSON_LENGTH,
  MAX_SHARE_PAYLOAD_LENGTH,
  decodeSharePayload,
  encodeSharePayload,
  isSharePayload,
  packSharePayload,
  toShareable,
  unpackSharePayload,
} from './share.ts';

const hotel = { lat: 41.9009, lng: 12.4943 };
const uffizi = { lat: 41.89, lng: 12.47 };

/** Everything private that a trip can hold, each with a marker the tests can search for. */
function privateTrip(): Itinerary {
  return trip(
    [
      [
        act('checkin', '09:00', {
          title: 'Check in at Hotel Artemide',
          type: 'logistics',
          description: 'Drop bags at Hotel Artemide. Booking ref ZZTOP99812.',
          location: 'Via Nazionale 22, 00184 Rome',
          coordinates: hotel,
          place: { provider: 'osm', id: 'osm:node/7', name: 'Hotel Artemide', address: 'Via Nazionale 22' },
          verification: 'verified',
          imageUrl: 'https://img.example.com/artemide.jpg',
          links: [{ kind: 'official', label: 'Website', url: 'https://hotel.example.com/' }],
          sources: [{ title: 'Hotel page', url: 'https://hotel.example.com/rome' }],
          priceDetail: { category: 'paid', bookingLink: 'https://hotel.example.com/book' },
          leg: leg(option('walk', 12, { polyline: 'SECRETPOLYLINE', summary: 'Walk from Hotel Artemide' })),
        }),
        act('museum', '11:00', {
          title: 'Capitoline Museums',
          description: 'Your flight AZ 610 landed, so take it easy. Confirmation: 7788991122',
          location: 'Piazza del Campidoglio 1',
          coordinates: uffizi,
          place: { provider: 'google', id: 'ChIJ_cap', name: 'GOOGLENAME', address: 'GOOGLEADDRESS' },
          estimatedCost: 30,
          actualCost: 4321,
          feedback: 'dislike',
          userNotes: 'MYSECRETNOTE',
          why: 'WHYFORYOU you love statues',
          tags: ['museum', 'STEPFREETAG', 'indoor', 'evening'],
          timeChosen: true,
          tips: ['Show PNR XKQPLM at the desk', 'Closed Mondays'],
          transportToNext: 'LEGACYTRANSPORT',
          selectedTransport: 'LEGACYSELECTED',
          googleMapsUrl: 'https://maps.google.com/?cid=555',
          warnings: [{ code: 'closed', severity: 'error', message: 'WARNINGTEXT' }],
          links: [
            { kind: 'maps', label: 'Map', url: 'https://www.google.com/maps/search/?api=1&query=x' },
            { kind: 'directions', label: 'From hotel', url: 'https://www.google.com/maps/dir/?api=1' },
            { kind: 'tickets', label: 'Tickets', url: 'https://museum.example.com/tickets' },
            { kind: 'reservation', label: 'My booking', url: 'https://x.example.com/b?pin=1234&bn=99' },
            { kind: 'info', label: 'Near', url: 'https://x.example.com/near/hotel-artemide' },
            { kind: 'info', label: 'Flight', url: 'https://x.example.com/status?f=AZ610' },
            { kind: 'info', label: 'Bad', url: 'javascript:alert(1)' },
          ],
          leg: leg(option('walk', 9, { source: 'google' }), option('taxi', 4)),
        }),
        act('breakfast', '13:00', {
          title: 'Coffee at the Hotel Artemide',
          type: 'food',
          coordinates: hotel,
        }),
      ],
      [
        act('free', '10:00', {
          title: 'Lazy morning',
          type: 'leisure',
          coordinates: { lat: 41.901, lng: 12.4944 },
        }),
      ],
    ],
    {
      id: 'trip-private',
      destination: 'Rome',
      title: 'Rome from Hotel Artemide',
      summary: 'Two days around Hotel Artemide.',
      totalBudget: 900,
      verifiedAt: '2026-04-01T00:00:00Z',
      createdAt: '2026-03-01T00:00:00Z',
      timeZone: 'Europe/Rome',
      notes: 'ANNIVERSARYBRIEF',
      preferences: { dietary: ['SECRETDIET'], notes: 'PREFNOTE' },
      interests: ['art'],
      wishlist: [{ id: 'w', content: 'WISHCONTENT', type: 'text' }],
      generatedBy: { model: 'MODELNAME', mode: 'live' },
      logistics: {
        arrival: {
          type: 'flight',
          location: 'FCO (AZ610)',
          time: '08:00',
          reference: 'AZ610 / XK9Q2L',
          address: 'ARRIVALADDRESS',
          coordinates: { lat: 41.8, lng: 12.25 },
        },
        departure: { type: 'train', location: 'Roma Termini', time: '18:00 FR 9612', reference: 'FR9612' },
        accommodation: {
          name: 'Hotel Artemide',
          address: 'Via Nazionale 22, 00184 Rome',
          coordinates: hotel,
        },
      },
    },
  );
}

const stops = (itinerary: Itinerary) => itinerary.days.flatMap((d) => d.activities);
const byId = (itinerary: Itinerary, id: string) => stops(itinerary).find((a) => a.id === id)!;

describe('toShareable by default', () => {
  const input = privateTrip();
  const before = JSON.stringify(input);
  const shared = toShareable(input);
  const json = JSON.stringify(shared);

  it.each([
    ['accommodation name', /artemide/i],
    ['accommodation street', /nazionale|00184/i],
    ['accommodation coordinates', /41\.9009|12\.4943/],
    ['flight number', /AZ ?610/],
    ['train number', /FR ?9612/],
    ['booking references', /XK9Q2L|ZZTOP99812|7788991122|XKQPLM/],
    ['arrival address', /ARRIVALADDRESS/],
    ['user notes', /MYSECRETNOTE/],
    ['trip brief', /ANNIVERSARYBRIEF/],
    ['personal reasons', /WHYFORYOU/],
    ['what the traveler needs', /STEPFREETAG/],
    ['actual cost', /4321|actualCost/],
    ['feedback', /dislike/],
    ['wishlist', /WISHCONTENT/],
    ['preferences', /SECRETDIET|PREFNOTE|preferences/],
    ['legacy fields', /LEGACY|transportToNext|selectedTransport/],
    ['warnings', /WARNINGTEXT/],
    ['route geometry', /SECRETPOLYLINE/],
    ['Google content', /GOOGLENAME|GOOGLEADDRESS|cid=555|"google"(?!,"id")/],
    ['map and booking links', /maps\/search|maps\/dir|pin=1234|javascript/],
    ['model name', /MODELNAME/],
  ])('removes the %s', (_label, secret) => {
    expect(JSON.stringify(input)).toMatch(secret);
    expect(json).not.toMatch(secret);
  });

  it('keeps the plan and stays a valid itinerary', () => {
    expect(ItinerarySchema.parse(shared)).toEqual(shared);
    expect(shared).toMatchObject({
      id: 'trip-private',
      destination: 'Rome',
      title: 'Rome from the accommodation',
      summary: 'Two days around the accommodation.',
      totalBudget: 900,
      currency: 'EUR',
      interests: ['art'],
      timeZone: 'Europe/Rome',
      wishlist: [],
      generatedBy: { mode: 'live' },
    });
    expect(shared.days.map((d) => d.date)).toEqual(['2026-05-04', '2026-05-05']);
    expect(stops(shared).map((a) => [a.id, a.time])).toEqual(stops(input).map((a) => [a.id, a.time]));
    expect(byId(shared, 'museum')).toMatchObject({
      title: 'Capitoline Museums',
      location: 'Piazza del Campidoglio 1',
      description: 'Your flight landed, so take it easy.',
      estimatedCost: 30,
      feedback: 'neutral',
      tags: ['indoor', 'evening'],
      timeChosen: true,
      place: { provider: 'google', id: 'ChIJ_cap' },
      links: [{ kind: 'tickets', label: 'Tickets', url: 'https://museum.example.com/tickets' }],
    });
    // a leg holding Google route options goes whole; the viewer's app computes legs afresh
    expect(byId(shared, 'museum')).not.toHaveProperty('leg');
    expect(byId(shared, 'museum').tips).toEqual(['Show at the desk', 'Closed Mondays']);
  });

  it('keeps times, places of transfer and the area of the stay', () => {
    expect(shared.logistics).toEqual({
      arrival: { type: 'flight', location: 'FCO', time: '08:00' },
      departure: { type: 'train', location: 'Roma Termini', time: '18:00' },
      accommodation: { name: '', address: 'Rome' },
    });
  });

  it('hides where stops at the accommodation are', () => {
    for (const id of ['checkin', 'breakfast', 'free']) {
      const stop = byId(shared, id);
      expect(stop.location).toBe('Rome');
      for (const field of ['coordinates', 'place', 'imageUrl', 'links', 'sources', 'verification', 'leg']) {
        expect(stop).not.toHaveProperty(field);
      }
    }
    expect(byId(shared, 'checkin').title).toBe('Check in at the accommodation');
    expect(byId(shared, 'breakfast').title).toBe('Coffee at the accommodation');
  });

  it('does not say how far the accommodation is from known places', () => {
    const walk = () => leg(option('walk', 12, { distanceMeters: 1437, source: 'osrm' }));
    const away = { lat: 41.89, lng: 12.47 };
    const day = [
      act('out', '09:00', { title: 'Leave the hotel', type: 'logistics', coordinates: hotel, leg: walk() }),
      act('forum', '10:00', { title: 'Forum', coordinates: away, leg: walk() }),
      act('lunch', '13:00', { title: 'Lunch', type: 'food', coordinates: away, leg: walk() }),
      act('rest', '15:00', { title: 'Rest', type: 'leisure', coordinates: hotel }),
    ];
    const plan = trip([day], {
      logistics: { ...trip([]).logistics, accommodation: { name: 'X', address: '', coordinates: hotel } },
    });
    const distances = (itinerary: Itinerary) =>
      stops(itinerary).map((a) => a.leg?.options[0]?.distanceMeters);
    expect(distances(toShareable(plan))).toEqual([undefined, 1437, undefined, undefined]);
    expect(distances(toShareable(plan, { includeLogistics: true }))).toEqual([1437, 1437, 1437, undefined]);
  });

  it('does not touch the input and is idempotent', () => {
    expect(JSON.stringify(input)).toBe(before);
    expect(toShareable(shared)).toEqual(shared);
  });
});

describe('toShareable options', () => {
  it('keeps the mark of what is meant for the evening, so that a copy leaves it there', () => {
    const plan = trip([[act('view', '19:00', { type: 'nature', tags: ['outdoor', 'romantic', 'evening'] })]]);
    const [view] = stops(toShareable(plan));
    expect(view?.tags).toEqual(['outdoor', 'evening']);
    expect(isForTheEvening(view!)).toBe(true);
  });

  it('can keep the logistics', () => {
    const shared = toShareable(privateTrip(), { includeLogistics: true });
    expect(shared.logistics.arrival).toMatchObject({
      reference: 'AZ610 / XK9Q2L',
      address: 'ARRIVALADDRESS',
    });
    expect(shared.logistics.accommodation).toEqual({
      name: 'Hotel Artemide',
      address: 'Via Nazionale 22, 00184 Rome',
      coordinates: hotel,
    });
    expect(byId(shared, 'checkin')).toMatchObject({
      title: 'Check in at Hotel Artemide',
      coordinates: hotel,
    });
    expect(JSON.stringify(shared)).not.toMatch(/MYSECRETNOTE|4321|GOOGLENAME|SECRETPOLYLINE/);
  });

  it('can keep the notes', () => {
    const shared = toShareable(privateTrip(), { includeNotes: true });
    expect(shared.notes).toBe('ANNIVERSARYBRIEF');
    expect(byId(shared, 'museum')).toMatchObject({
      userNotes: 'MYSECRETNOTE',
      why: 'WHYFORYOU you love statues',
    });
    expect(JSON.stringify(shared)).not.toMatch(/artemide|4321/i);
  });

  it('can keep the actual costs', () => {
    const shared = toShareable(privateTrip(), { includeCosts: true });
    expect(byId(shared, 'museum').actualCost).toBe(4321);
    expect(JSON.stringify(shared)).not.toMatch(/MYSECRETNOTE|artemide/i);
  });

  it('redacts notes that are kept without logistics', () => {
    const input = privateTrip();
    input.notes = 'Meet at Hotel Artemide, booking code: QQ12345';
    expect(toShareable(input, { includeNotes: true }).notes).toBe('Meet at the accommodation');
  });
});

describe('toShareable redaction judgement', () => {
  const stay = (accommodation: Partial<TripLogistics['accommodation']>, arrival = '') => ({
    ...trip([]).logistics,
    arrival: { type: 'car' as const, location: arrival, time: '10:00' },
    accommodation: { name: '', address: '', ...accommodation },
  });
  const shareStop = (overrides: Partial<Activity>, logistics = stay({})) =>
    toShareable(trip([[act('a', '09:00', overrides)]], { destination: 'Rome', logistics })).days[0]!
      .activities[0]!;

  it('does not blank out a neighbourhood or a generic name', () => {
    const logistics = stay({ name: 'Home', address: 'Trastevere' });
    const stop = shareStop({ title: 'Homemade pasta in Trastevere', location: 'Trastevere' }, logistics);
    expect(stop).toMatchObject({ title: 'Homemade pasta in Trastevere', location: 'Trastevere' });
    expect(toShareable(trip([], { destination: 'Rome', logistics })).logistics.accommodation.address).toBe(
      'Rome',
    );
  });

  it('matches whole words only', () => {
    const stop = shareStop({ title: 'Nestlé shop and Nests' }, stay({ name: 'Nest' }));
    expect(stop.title).toBe('Nestlé shop and Nests');
  });

  it('keeps prices, times, transit lines and ordinary numbers', () => {
    const text = 'Ticket: 10-15 euros. Order: 2 gelati. Take bus 64 or train to Ostia at 10:30.';
    expect(shareStop({ description: text }).description).toBe(text);
    expect(shareStop({ title: 'Drive the A1', type: 'transport' }).title).toBe('Drive the A1');
  });

  it.each([
    ['Booking number 4455-6677-88, keep it', 'keep it'],
    ['Confirmation: 123456789 at the desk', 'at the desk'],
    ['Reservation: 2026-05-04 at 20:00', 'Reservation: 2026-05-04 at 20:00'],
    ['Ticket: 1000-1500 yen', 'Ticket: 1000-1500 yen'],
  ])('reads a numeric code in %j', (text, expected) => {
    expect(shareStop({ description: text }).description).toBe(expected);
  });

  it('does not treat an airport check-in as the accommodation', () => {
    const stop = shareStop({
      title: 'Check-in for your flight',
      type: 'logistics',
      location: 'FCO Terminal 1',
    });
    expect(stop.location).toBe('FCO Terminal 1');
  });

  it('still names a stop that was only a flight number', () => {
    expect(shareStop({ title: 'BA 117', type: 'transport' }).title).toBe('Travel');
  });

  it('blanks a street address typed as the place of arrival', () => {
    const logistics = stay({}, 'Via Appia 12, Latina');
    expect(toShareable(trip([], { logistics })).logistics.arrival).toEqual({
      type: 'car',
      location: '',
      time: '10:00',
    });
  });

  it.each(['123 Main St, Springfield', 'Hauptstr. 5, München', 'C/ Mayor 5, Madrid', 'Elm Road, Leeds'])(
    'blanks %j where a drive begins or ends',
    (home) => {
      expect(toShareable(trip([], { logistics: stay({}, home) })).logistics.arrival.location).toBe('');
      const byTrain = { ...stay({}), arrival: { type: 'train' as const, location: 'Gate 2', time: '' } };
      expect(toShareable(trip([], { logistics: byTrain })).logistics.arrival.location).toBe('Gate 2');
    },
  );

  it.each([
    'Via Nazionale 22, Rome',
    'Via Nazionale, 22, 00184 Roma RM, Italy',
    '22, Via Nazionale, Monti, Roma',
    'Casa Bella, Via Nazionale, 22, 00184 Roma',
    'Casa Bella, 22, Via Nazionale, Monti, Roma',
  ])('finds the house in %j, and leaves a sight in the same street its place', (address) => {
    const logistics = stay({ address });
    expect(shareStop({ description: 'Rest at Via Nazionale 22.' }, logistics).description).toBe(
      'Rest at the accommodation.',
    );
    expect(shareStop({ title: 'Lunch', location: 'Via Nazionale, 22' }, logistics).location).toBe('Rome');
    const sight = { title: 'Palazzo delle Esposizioni', location: 'Via Nazionale 194', coordinates: hotel };
    expect(shareStop({ ...sight, description: 'A walk down Via Nazionale.' }, logistics)).toMatchObject({
      ...sight,
      description: 'A walk down Via Nazionale.',
    });
  });

  it.each(['Via Nazionale 22, 00184 Rome', 'Via Nazionale, 00184 Rome'])(
    'hides the street of %j where the text is about the stay',
    (address) => {
      const logistics = stay({ name: 'Artemide', address });
      const say = (description: string) => shareStop({ description }, logistics).description;
      expect(say('Leave your hotel on Via Nazionale.')).toBe('Leave your hotel on a nearby street.');
      expect(say('Artemide is close. Via Nazionale is loud.')).toBe(
        'The accommodation is close. A nearby street is loud.',
      );
      const rest = shareStop(
        { title: 'Rest at the hotel', type: 'leisure', location: 'Via Nazionale, Rome', coordinates: hotel },
        logistics,
      );
      expect(rest).toMatchObject({ location: 'Rome' });
      expect(rest.coordinates).toBeUndefined();
    },
  );

  it.each([
    'Hotel Artemide, Rome',
    'Hotel Artemide (Rome)',
    'Hotel Artemide - Roma centro',
    'Hotel Artemide, Via Nazionale 22',
  ])('finds the stay typed as %j by its name', (name) => {
    expect(shareStop({ description: 'Leave the bags at Hotel Artemide.' }, stay({ name })).description).toBe(
      'Leave the bags at the accommodation.',
    );
  });

  it.each([
    ['Colosseum - luxury apartment', 'Colosseum'],
    ['Trevi Fountain (studio)', 'Trevi Fountain'],
    ['Villa Borghese | 2 bedrooms', 'Villa Borghese'],
  ])('leaves the sight alone that %j is named after', (name, sight) => {
    const plan = trip(
      [
        [
          act('in', '09:00', { title: `Check in at ${name}`, type: 'logistics' }),
          act('see', '10:00', { title: sight, location: sight, coordinates: { lat: 41.89, lng: 12.49 } }),
          act('eat', '13:00', { title: 'Lunch', description: `Close to the ${sight}.` }),
        ],
      ],
      { logistics: stay({ name }) },
    );
    expect(stops(toShareable(plan))).toMatchObject([
      { title: 'Check in at the accommodation' },
      { title: sight, location: sight, coordinates: { lat: 41.89, lng: 12.49 } },
      { description: `Close to the ${sight}.` },
    ]);
  });

  it.each(['food', 'nightlife'] as const)(
    'does not take the stay for a sight because of a %s stop there that is not on the map',
    (type) => {
      const plan = trip(
        [
          [
            act('there', '09:00', { title: 'An hour at Casa Maria', type }),
            act('walk', '10:00', { title: 'Forum', description: 'Ten minutes from Casa Maria.' }),
          ],
        ],
        { logistics: stay({ name: 'Casa Maria, Trastevere' }) },
      );
      plan.days[0]!.title = 'Settling in at Casa Maria';
      const shared = toShareable(plan);
      expect(JSON.stringify(shared)).not.toContain('Casa Maria');
      expect(stops(shared)).toMatchObject([
        { title: 'An hour at the accommodation' },
        { description: 'Ten minutes from the accommodation.' },
      ]);
    },
  );

  it('finds a stay without "hotel" in its name by the first part of it', () => {
    const shared = shareStop(
      { title: 'Leave the bags at Casa Maria', type: 'logistics' },
      stay({ name: 'Casa Maria, Trastevere' }),
    );
    expect(shared.title).toBe('Leave the bags at the accommodation');
  });

  it('does not take the town in the name of the stay for the stay', () => {
    const plan = trip([[act('a', '09:00', { title: 'Walk through Rome', location: 'Rome' })]], {
      destination: 'Rome, Italy',
      logistics: stay({ name: 'Rome, near the station' }),
    });
    expect(stops(toShareable(plan))[0]).toMatchObject({ title: 'Walk through Rome', location: 'Rome' });
  });

  it('does not invent an address for a trip without a stay', () => {
    expect(toShareable(trip([])).logistics.accommodation).toEqual({ name: '', address: '' });
  });

  it.each([
    ['Hôtel Régina', 'Walk back to Hotel Regina to rest'],
    ['Hotel Regina', 'Walk back to HÔTEL RÉGINA to rest'],
    ['Hôtel Régina', 'Walk back to Ho\u0302tel Re\u0301gina to rest'],
    ["L'Hôtel du Moulin", 'Walk back to L’Hôtel du Moulin to rest'],
    ['Saint-Germain Suites', 'Walk back to Saint Germain Suites to rest'],
    ['Smith & Sons Inn', 'Walk back to Smith and Sons Inn to rest'],
    ['St. Regis Hotel', 'Walk back to St Regis Hotel to rest'],
    ['The Savoy Hotel', 'Walk back to Hotel Savoy to rest'],
    ['Hotel Artemide', 'Walk back to Artemide Hotel to rest'],
    ['Gästehaus Weiß', 'Walk back to Gastehaus Weiss to rest'],
  ])('finds the stay %j however it is written in %j', (name, title) => {
    expect(shareStop({ title }, stay({ name })).title).toBe('Walk back to the accommodation to rest');
  });

  it.each([
    [{ name: '京都タワーホテル' }, '京都タワーホテルに荷物を預ける'],
    [{ name: '上海和平饭店' }, '在上海和平饭店办理入住'],
    [{ name: 'โรงแรมสุโขทัย' }, 'พักที่โรงแรมสุโขทัยคืนนี้'],
    [{ name: '신라호텔 서울' }, '신라호텔 서울에서 아침 식사'],
    [{ address: '東塩小路町901' }, '東塩小路町901で朝食'],
    [{ address: '10 Rue du Four, Paris' }, 'Coffee at Rue du Four 10'],
  ])('finds the stay %j between words that no space sets apart', (accommodation, title) => {
    const shared = shareStop({ title }, stay(accommodation)).title;
    expect(shared).toContain('ccommodation');
    expect(shared).not.toMatch(/京都|和平|สุโขทัย|신라|東塩|Four/);
  });

  it('knows the stay by the name the map has for it, too', () => {
    const place = {
      provider: 'osm' as const,
      id: 'osm:way/1',
      name: 'Palazzo Artemide',
      address: 'Via Uno 1',
    };
    const logistics = stay({ name: 'our base', address: '', place });
    expect(shareStop({ description: 'Back to Palazzo Artemide, Via Uno 1.' }, logistics).description).toBe(
      'Back to the accommodation.',
    );
  });

  it('hides a breakfast in the same building, but not a sight around the corner', () => {
    const logistics = stay({ name: 'Hotel Artemide', coordinates: hotel });
    const at = (meters: number) => ({ lat: hotel.lat + meters / 111_195, lng: hotel.lng });
    const hidden = (overrides: Partial<Activity>) =>
      shareStop(overrides, logistics).coordinates === undefined;
    expect(hidden({ title: 'Breakfast', type: 'food', coordinates: at(10) })).toBe(true);
    expect(hidden({ title: 'Hotel breakfast', type: 'food', coordinates: at(90) })).toBe(true);
    const description = 'In the courtyard of Hotel Artemide.';
    expect(hidden({ title: 'Breakfast', type: 'food', description, coordinates: at(90) })).toBe(true);
    expect(hidden({ title: 'Baths of Diocletian', type: 'culture', coordinates: at(90) })).toBe(false);
    expect(hidden({ title: 'Baths of Diocletian', type: 'culture', description, coordinates: at(600) })).toBe(
      false,
    );
  });

  it.each([
    ['Booking reference XK9Q2L', ''],
    ['Booking reference HMQWPLKJ', ''],
    ['Bring ID. Booking reference 4455', 'Bring ID.'],
    ['Booking reference needed at the door', 'Booking reference needed at the door'],
  ])('takes the reference out of the note %j that an import wrote', (userNotes, expected) => {
    const plan = trip([[act('a', '09:00', { userNotes })]], { logistics: stay({}) });
    expect(stops(toShareable(plan, { includeNotes: true }))[0]!.userNotes).toBe(expected);
  });

  it('finds the street behind a building name in an address', () => {
    const stop = shareStop(
      { description: 'Turn into Via Roma 1 by the fountain.' },
      stay({ address: 'Palazzo Blu, Via Roma 1, 00100 Rome' }),
    );
    expect(stop.description).toBe('Turn into the accommodation by the fountain.');
  });

  const withReference = (reference: string, description: string) => {
    const logistics = stay({});
    logistics.arrival = { ...logistics.arrival, reference } as typeof logistics.arrival;
    return shareStop({ description }, logistics).description;
  };

  it.each([
    ['az 610', 'Land with AZ610.', 'Land with.'],
    ['Flight AZ 610 on May 12 at 10', 'Free from May 12, dinner at 10.', 'Free from May 12, dinner at 10.'],
    ['Flight AZ 610 on May 12 at 10', 'Meet AZ610 arrivals.', 'Meet arrivals.'],
    ['XKQPLM', 'Show xkqplm and XKQPLM.', 'Show and.'],
    ['DEPART MONDAY', 'We depart after lunch.', 'We depart after lunch.'],
    ['booked', 'Tickets are booked.', 'Tickets are booked.'],
    ['none', 'There is none left.', 'There is none left.'],
  ])('with the reference %j cleans %j', (reference, text, expected) => {
    expect(withReference(reference, text)).toBe(expected);
  });

  it('copes with a whole pasted e-mail in any logistics field', () => {
    const paste = `Hotel ${'very '.repeat(20_000)}long, PNR QZ81KD`;
    const logistics = stay({ name: paste, address: paste });
    logistics.arrival = { ...logistics.arrival, reference: paste } as typeof logistics.arrival;
    expect(shareStop({ description: 'Code QZ81KD' }, logistics).description).toBe('Code');
  });

  // These patterns once backtracked cubically or quadratically: seconds to hours, not milliseconds.
  it.each([
    ['blanks after a label', `booking ref${' '.repeat(100_000)}x`],
    ['blanks after a locator label', `PNR${' '.repeat(100_000)}x`],
    ['blank lines inside edited text', `x AZ610 x${'\n'.repeat(100_000)}x`],
    ['dashes inside edited text', `x AZ610 x${'- '.repeat(100_000)}x`],
    ['the stay named over and over', 'Hotel Artemide '.repeat(10_000)],
  ])('stays fast on %s', (_label, description) => {
    const logistics = stay({ name: 'Hotel Artemide' });
    logistics.arrival = { ...logistics.arrival, reference: 'AZ610' } as typeof logistics.arrival;
    const started = performance.now();
    shareStop({ description }, logistics);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

function roundTrip(itinerary: Itinerary): Itinerary | null {
  return decodeSharePayload(encodeSharePayload(itinerary));
}

/** Text from all over Unicode, including quotes, separators and astral characters. */
function randomText(next: () => number): string {
  const pools = ['abc ', 'éàçñ', '東京寺院', 'Ελλάδα', '🍨🏛️', '"\\/&<>%+$#=?\n\t', '\u0000\u2028'];
  let out = '';
  const length = Math.floor(next() * 60);
  for (let i = 0; i < length; i++) {
    const chars = [...pools[Math.floor(next() * pools.length)]!];
    out +=
      next() < 0.05
        ? String.fromCharCode(Math.floor(next() * 0xd7ff))
        : chars[Math.floor(next() * chars.length)]!;
  }
  return out;
}

describe('share payloads', () => {
  const shared = toShareable(privateTrip());
  const payload = encodeSharePayload(shared);

  it('round-trips a shareable trip', () => {
    expect(roundTrip(shared)).toEqual(shared);
    expect(roundTrip(trip([]))).toEqual(trip([]));
  });

  it('is versioned, URL-safe and much smaller than the JSON', () => {
    expect(payload).toMatch(/^c1\.[A-Za-z0-9+\-$]+$/);
    expect(payload.length).toBeLessThan(JSON.stringify(shared).length * 0.8);
  });

  it('round-trips arbitrary text', () => {
    const next = random(7);
    for (let run = 0; run < 60; run++) {
      const itinerary = trip(
        [
          Array.from({ length: 4 }, (_, i) =>
            act(`a${i}`, '09:00', { title: randomText(next), description: randomText(next).repeat(run % 4) }),
          ),
        ],
        { destination: randomText(next) },
      );
      expect(roundTrip(itinerary)).toEqual(itinerary);
    }
  });

  it('round-trips a large trip with many distinct characters', () => {
    const next = random(11);
    const itinerary = trip(
      Array.from({ length: 14 }, (_, d) =>
        Array.from({ length: 8 }, (_, i) =>
          act(`d${d}a${i}`, '09:00', {
            description: Array.from({ length: 300 }, () =>
              String.fromCharCode(32 + Math.floor(next() * 3000)),
            ).join(''),
          }),
        ),
      ),
    );
    expect(roundTrip(itinerary)).toEqual(itinerary);
  });

  it('reads what the library itself compresses', () => {
    const itinerary = trip([[act('a', '09:00', { title: 'Zoë '.repeat(500) })]]);
    const library = `c1.${lzString.compressToEncodedURIComponent(JSON.stringify(itinerary))}`;
    expect(decodeSharePayload(library)).toEqual(itinerary);
  });

  it('survives the ways links get mangled', () => {
    expect(payload).toContain('+');
    expect(decodeSharePayload(payload.replace(/\+/g, ' '))).toEqual(shared);
    expect(decodeSharePayload(encodeURIComponent(payload))).toEqual(shared);
    expect(decodeSharePayload(`  ${payload}\n`)).toEqual(shared);
    expect(decodeSharePayload(payload.replace(/(.{60})/g, '$1\r\n'))).toEqual(shared);
  });

  const compressed = (json: string) => `c1.${lzString.compressToEncodedURIComponent(json)}`;
  const valid = JSON.parse(JSON.stringify(trip([[act('a', '09:00')]]))) as Itinerary;
  const forged = (change: (it: Itinerary) => void) => {
    const copy = structuredClone(valid);
    change(copy);
    return compressed(JSON.stringify(copy));
  };

  it.each<[string, string]>([
    ['nothing', ''],
    ['the prefix alone', 'c1.'],
    ['another version', payload.replace('c1.', 'c2.')],
    ['no prefix', payload.slice(3)],
    ['a truncated link', payload.slice(0, payload.length / 2)],
    ['characters outside the alphabet', 'c1.abc*def'],
    ['a broken percent escape', 'c1.%E0%A4%A'],
    ['noise', 'c1.zzzzzzzzzzzzzzzz'],
    ['text that is not JSON', compressed('hello')],
    ['JSON that is not a trip', compressed('{"days":[]}')],
    ['a null', compressed('null')],
    ['an impossible date', forged((it) => (it.days[0]!.date = '2026-02-30'))],
    ['an impossible start date', forged((it) => (it.startDate = '2026-13-01'))],
    ['an invalid time', forged((it) => (it.days[0]!.activities[0]!.time = '25:00'))],
  ])('rejects %s', (_label, input) => {
    expect(decodeSharePayload(input)).toBeNull();
  });

  it('never throws, whatever is changed in a payload', () => {
    const next = random(3);
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+-$';
    for (let run = 0; run < 400; run++) {
      const at = 3 + Math.floor(next() * (payload.length - 3));
      const swapped = alphabet[Math.floor(next() * alphabet.length)]!;
      const tampered = payload.slice(0, at) + swapped + payload.slice(at + 1);
      const result = decodeSharePayload(tampered);
      if (result) expect(ItinerarySchema.safeParse(result).success).toBe(true);
    }
  });

  it('refuses oversized payloads and decompression bombs', () => {
    expect(decodeSharePayload(`c1.${'A'.repeat(MAX_SHARE_PAYLOAD_LENGTH)}`)).toBeNull();
    // A valid trip, twice the size limit, in a couple of kilobytes of link.
    const bomb = compressed(JSON.stringify({ ...valid, summary: 'a'.repeat(2 * MAX_SHARE_JSON_LENGTH) }));
    expect(bomb.length).toBeLessThan(5000);
    expect(decodeSharePayload(bomb)).toBeNull();
  });

  it('accepts a trip just within the size limit', () => {
    const size = JSON.stringify(valid).length;
    const fits = compressed(
      JSON.stringify({ ...valid, summary: 'a'.repeat(MAX_SHARE_JSON_LENGTH - size - 20) }),
    );
    expect(decodeSharePayload(fits)).not.toBeNull();
  });

  it('strips links that could run code', () => {
    const bad = 'javascript:alert(1)';
    const decoded = decodeSharePayload(
      forged((it) => {
        it.coverImageUrl = '//evil.example/x';
        it.sources = [{ title: 's', url: bad }];
        const stop = it.days[0]!.activities[0]!;
        stop.googleMapsUrl = bad;
        stop.imageUrl = 'data:text/html,x';
        stop.priceDetail = { category: 'paid', bookingLink: bad };
        stop.links = [
          { kind: 'info', label: 'bad', url: bad },
          { kind: 'info', label: 'ok', url: 'https://ok.example/' },
        ];
        stop.sources = [{ title: 's', url: bad }];
        it.wishlist = [
          {
            id: 'w',
            content: bad,
            type: 'url',
            source: { url: bad, thumbnailUrl: bad },
            places: [
              {
                name: 'p',
                place: {
                  provider: 'osm',
                  id: 'o',
                  name: 'p',
                  googleMapsUri: bad,
                  photo: { url: 'https://ok.example/p.jpg', attributions: [{ name: 'n', url: bad }] },
                },
              },
            ],
          },
        ];
      }),
    )!;
    const json = JSON.stringify(decoded);
    expect(json.match(/javascript:/g)).toHaveLength(1);
    expect(json).not.toMatch(/evil\.example|data:text/);
    // The pasted text survives, but is no longer marked as a link.
    expect(decoded.wishlist[0]).toMatchObject({ content: bad, type: 'text' });
    expect(decoded.days[0]!.activities[0]!.links).toEqual([
      { kind: 'info', label: 'ok', url: 'https://ok.example/' },
    ]);
  });

  it('never puts Google content in a link', () => {
    const decoded = roundTrip(privateTrip())!;
    expect(JSON.stringify(decoded)).not.toMatch(/GOOGLENAME|GOOGLEADDRESS|cid=555/);
    expect(byId(decoded, 'museum')).not.toHaveProperty('coordinates');
    expect(byId(decoded, 'museum')).not.toHaveProperty('leg');
  });
});

describe('payloads compressed by the browser', () => {
  const shared = toShareable(privateTrip());
  const valid = JSON.parse(JSON.stringify(trip([[act('a', '09:00')]]))) as Itinerary;

  it('carry any trip there and back, in less than half the length for a real one', async () => {
    expect(await unpackSharePayload(await packSharePayload(shared))).toEqual(shared);
    const next = random(5);
    for (let run = 0; run < 40; run++) {
      const stop = act('a', '09:00', { title: randomText(next), description: randomText(next).repeat(run) });
      const itinerary = trip([[stop]], { destination: randomText(next) });
      expect(await unpackSharePayload(await packSharePayload(itinerary))).toEqual(itinerary);
    }
    const week = trip(
      Array.from({ length: 7 }, (_, d) =>
        Array.from({ length: 6 }, (_, i) =>
          act(`d${d}a${i}`, `${9 + i}:00`.padStart(5, '0'), {
            title: `Museum ${Math.floor(next() * 1e6)}`,
            location: `Via ${Math.floor(next() * 1e6)}, Rome`,
            coordinates: { lat: 41 + next(), lng: 12 + next() },
            leg: leg(
              option('walk', 9, { distanceMeters: 632 }),
              option('transit', 7),
              option('taxi', 4, { cost: 12 }),
            ),
          }),
        ),
      ),
    );
    expect((await packSharePayload(week)).length).toBeLessThan(encodeSharePayload(week).length / 2);
  });

  it('are safe in an address and never end in a hyphen', async () => {
    for (let n = 0; n < 60; n++) {
      expect(await packSharePayload({ ...valid, title: 'x'.repeat(n) })).toMatch(/^d1\.[\w-]+[a-z]$/);
    }
  });

  it('survive what apps do to links', async () => {
    const payload = await packSharePayload(shared);
    for (const mangled of [
      `  ${payload}\n`,
      payload.replace(/(.{60})/g, '$1\r\n'),
      encodeURIComponent(payload),
      ...['.', ')', '>', '*', '_', '-', '_)', ' and more', '?utm_source=chat'].map((tail) => payload + tail),
    ]) {
      expect(await unpackSharePayload(mangled), mangled.slice(-12)).toEqual(shared);
    }
  });

  it('are refused when anything in them was lost or changed', async () => {
    const payload = await packSharePayload(shared);
    for (const cut of [3, 4, 40, Math.floor(payload.length / 2), payload.length - 2]) {
      expect(await unpackSharePayload(payload.slice(0, cut))).toBeNull();
    }
    const next = random(9);
    for (let run = 0; run < 200; run++) {
      const at = 3 + Math.floor(next() * (payload.length - 6));
      const other = payload[at] === 'A' ? 'B' : 'A';
      expect(await unpackSharePayload(payload.slice(0, at) + other + payload.slice(at + 1))).toBeNull();
    }
  });

  it('cannot be made to fill the memory', async () => {
    const summary = 'a'.repeat(20 * MAX_SHARE_JSON_LENGTH);
    const bomb = await packSharePayload({ ...valid, summary });
    expect(bomb.length).toBeLessThan(20_000);
    expect(await unpackSharePayload(bomb)).toBeNull();
    expect(await unpackSharePayload(`d1.${'A'.repeat(MAX_SHARE_PAYLOAD_LENGTH)}x`)).toBeNull();
  });

  it('do not lock out old links, nor browsers that cannot compress', async () => {
    const old = encodeSharePayload(shared);
    expect(await unpackSharePayload(old)).toEqual(shared);
    vi.stubGlobal('CompressionStream', undefined);
    expect(await packSharePayload(shared)).toBe(old);
    expect([old, 'd1.x', 'main', ''].map(isSharePayload)).toEqual([true, true, false, false]);
  });
});
