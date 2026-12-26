import { describe, expect, it } from 'vitest';
import { encodePolyline } from '../../../shared/engine/geo.ts';
import type { Activity, ExtractedPlace, Itinerary, TransportOption } from '../../../shared/schemas.ts';
import { placeSummary, sampleItinerary } from '../../test/msw/fixtures.ts';
import {
  buildMapModel,
  hasGooglePositions,
  initialView,
  isStopPin,
  type MapModelOptions,
} from './mapModel.ts';

const options = (over: Partial<MapModelOptions> = {}): MapModelOptions => ({
  selectedDay: null,
  withholdGoogle: true,
  showSaved: true,
  preview: null,
  ...over,
});

function activity(trip: Itinerary, id: string): Activity {
  const found = trip.days.flatMap((d) => d.activities).find((a) => a.id === id);
  if (!found) throw new Error(`no activity ${id}`);
  return found;
}

const walk = (over: Partial<TransportOption> = {}): TransportOption => ({
  id: 'walk',
  mode: 'walk',
  label: 'Walk',
  durationMinutes: 8,
  source: 'osrm',
  ...over,
});

const ROUTE = [
  { lat: 43.7731, lng: 11.256 },
  { lat: 43.774, lng: 11.2551 },
  { lat: 43.7762, lng: 11.2547 },
];

const stopNames = (model: ReturnType<typeof buildMapModel>) =>
  model.pins.filter(isStopPin).map((pin) => pin.name);

describe('pins', () => {
  it('are numbered per day, in the day colour, and named after their stop', () => {
    const model = buildMapModel(sampleItinerary(), options());
    expect(stopNames(model)).toEqual([
      'Day 1, stop 1: Duomo',
      'Day 1, stop 2: Trattoria Mario',
      'Day 1, stop 3: Uffizi',
      'Day 2, stop 1: Boboli Gardens',
      'Day 2, stop 2: Gelateria',
    ]);
    expect(model.pins.filter(isStopPin).map((p) => [p.number, p.color])).toEqual([
      [1, 1],
      [2, 1],
      [3, 1],
      [1, 2],
      [2, 2],
    ]);
  });

  it('are hollow for stops nothing confirms as a real place', () => {
    const trip = sampleItinerary();
    activity(trip, 'duomo').verification = 'unverified';
    activity(trip, 'lunch').verification = 'ambiguous';
    activity(trip, 'uffizi').place = { provider: 'osm', id: 'osm:way/1' };
    const hollow = buildMapModel(trip, options())
      .pins.filter(isStopPin)
      .map((pin) => [pin.key, pin.hollow]);
    expect(hollow.slice(0, 3)).toEqual([
      ['duomo', true],
      ['lunch', false],
      ['uffizi', false],
    ]);
    // Without a verdict and without a place there is nothing to trust.
    expect(hollow[3]).toEqual(['boboli', true]);
  });

  it('are drawn as transfers for arrivals, departures and travel', () => {
    const trip = sampleItinerary();
    activity(trip, 'duomo').type = 'logistics';
    activity(trip, 'lunch').type = 'transport';
    expect(
      buildMapModel(trip, options())
        .pins.slice(0, 3)
        .map((p) => p.kind),
    ).toEqual(['transfer', 'transfer', 'stop']);
  });

  it('include the accommodation when it has a position', () => {
    const trip = sampleItinerary();
    expect(buildMapModel(trip, options()).pins.some((p) => p.kind === 'stay')).toBe(false);
    trip.logistics.accommodation.coordinates = { lat: 43.768, lng: 11.249 };
    const model = buildMapModel(trip, options({ selectedDay: 2 }));
    expect(model.pins.find((p) => p.kind === 'stay')?.name).toBe('Your stay: Hotel Arno');
    expect(model.tripPoints).toContainEqual({ lat: 43.768, lng: 11.249 });
  });

  it('lists stops without a position instead of dropping them', () => {
    const trip = sampleItinerary();
    delete activity(trip, 'lunch').coordinates;
    const model = buildMapModel(trip, options());
    expect(model.pins).toHaveLength(4);
    expect(model.unplaced).toMatchObject([
      { activityId: 'lunch', dayNumber: 1, number: 2, reason: 'no-position' },
    ]);
    // The numbers stay those of the list.
    expect(stopNames(model)[1]).toBe('Day 1, stop 3: Uffizi');
  });
});

describe('the day filter', () => {
  it('keeps the other days as faint context and fits the day', () => {
    const model = buildMapModel(sampleItinerary(), options({ selectedDay: 2 }));
    const pins = model.pins.filter(isStopPin);
    expect(pins.filter((p) => !p.faint).map((p) => p.key)).toEqual(['boboli', 'gelato']);
    expect(pins.filter((p) => p.faint)).toHaveLength(3);
    expect(model.viewPoints).toHaveLength(2);
    expect(model.tripPoints).toHaveLength(5);
    expect(model.dayNumber).toBe(2);
  });

  it('lists only that day’s missing stops', () => {
    const trip = sampleItinerary();
    delete activity(trip, 'lunch').coordinates;
    delete activity(trip, 'gelato').coordinates;
    expect(buildMapModel(trip, options({ selectedDay: 2 })).unplaced.map((s) => s.activityId)).toEqual([
      'gelato',
    ]);
  });

  it('falls back to every day when the selected one is gone, and to the trip when it has no pins', () => {
    expect(buildMapModel(sampleItinerary(), options({ selectedDay: 9 })).dayNumber).toBeNull();
    const trip = sampleItinerary();
    delete activity(trip, 'boboli').coordinates;
    delete activity(trip, 'gelato').coordinates;
    expect(buildMapModel(trip, options({ selectedDay: 2 })).viewPoints).toHaveLength(3);
  });
});

describe('route lines', () => {
  it('join neighbouring stops of a day, never across days or gaps', () => {
    const trip = sampleItinerary();
    expect(buildMapModel(trip, options()).lines.map((l) => l.key)).toEqual([
      'duomo>lunch',
      'lunch>uffizi',
      'boboli>gelato',
    ]);
    delete activity(trip, 'lunch').coordinates;
    expect(buildMapModel(trip, options()).lines.map((l) => l.key)).toEqual(['boboli>gelato']);
  });

  it('follow the measured geometry of the selected travel option', () => {
    const trip = sampleItinerary();
    activity(trip, 'duomo').leg = {
      options: [walk({ polyline: encodePolyline(ROUTE) }), walk({ id: 'drive', mode: 'drive' })],
      selectedOptionId: 'walk',
    };
    const [line, next] = buildMapModel(trip, options()).lines;
    expect(line).toMatchObject({ estimated: false, mode: 'walk' });
    expect(line?.path).toHaveLength(3);
    expect(line?.path[1]?.lat).toBeCloseTo(43.774, 4);
    expect(next).toMatchObject({ estimated: true, mode: 'other' });
  });

  it.each([
    ['no geometry', walk()],
    ['an estimate', walk({ source: 'estimate', polyline: encodePolyline(ROUTE) })],
    ['demo data', walk({ source: 'mock', polyline: encodePolyline(ROUTE) })],
    ['broken geometry', walk({ polyline: '!' })],
  ])('are straight and marked estimated for %s', (_name, option) => {
    const trip = sampleItinerary();
    activity(trip, 'duomo').leg = { options: [option], selectedOptionId: 'walk' };
    const line = buildMapModel(trip, options()).lines[0];
    expect(line).toMatchObject({ estimated: true, mode: 'walk' });
    expect(line?.path).toEqual([activity(trip, 'duomo').coordinates, activity(trip, 'lunch').coordinates]);
  });

  it('never draw a Google route on another map', () => {
    const trip = sampleItinerary();
    activity(trip, 'duomo').leg = {
      options: [walk({ source: 'google', polyline: encodePolyline(ROUTE) })],
      selectedOptionId: 'walk',
    };
    expect(buildMapModel(trip, options()).lines[0]?.estimated).toBe(true);
    expect(buildMapModel(trip, options({ withholdGoogle: false })).lines[0]?.estimated).toBe(false);
  });

  it('emphasise the selected day', () => {
    const emphasis = buildMapModel(sampleItinerary(), options({ selectedDay: 2 })).lines.map(
      (l) => l.emphasis,
    );
    expect(emphasis).toEqual(['faint', 'faint', 'strong']);
  });
});

describe('Google content on another map', () => {
  const google = () => {
    const trip = sampleItinerary();
    activity(trip, 'duomo').place = { provider: 'google', id: 'ChIJ1' };
    trip.logistics.accommodation = {
      name: 'Hotel Arno',
      address: '',
      coordinates: { lat: 43.768, lng: 11.249 },
      place: { provider: 'google', id: 'ChIJ2' },
    };
    return trip;
  };
  const googlePlace = placeSummary({ provider: 'google', id: 'ChIJ3' });

  it('is left off: stops, their lines, the stay, saved places and suggestions', () => {
    const trip = google();
    trip.wishlist = [
      { id: 'w', content: 'x', type: 'text', places: [{ name: 'Saved', place: googlePlace }] },
    ];
    const model = buildMapModel(
      trip,
      options({ preview: { source: 'chat', places: [placeSummary({ provider: 'google', id: 'ChIJ4' })] } }),
    );
    expect(model.pins.map((p) => p.key)).toEqual(['lunch', 'uffizi', 'boboli', 'gelato']);
    expect(model.lines.map((l) => l.key)).toEqual(['lunch>uffizi', 'boboli>gelato']);
    expect(model.unplaced).toMatchObject([{ activityId: 'duomo', reason: 'google' }]);
    expect(model.hiddenElsewhere).toBe(3);
    expect(model.tripPoints).toHaveLength(4);
    expect(hasGooglePositions(trip)).toBe(true);
  });

  it('is drawn on the Google map', () => {
    const model = buildMapModel(google(), options({ withholdGoogle: false }));
    expect(model.pins.map((p) => p.key)).toContain('duomo');
    expect(model.pins.some((p) => p.kind === 'stay')).toBe(true);
    expect(model.unplaced).toEqual([]);
  });

  it('is what decides whether a fallback map may show the trip', () => {
    expect(hasGooglePositions(sampleItinerary())).toBe(false);
  });
});

describe('saved places and suggestions', () => {
  const saved = () => {
    const trip = sampleItinerary();
    trip.wishlist = [
      {
        id: 'w1',
        content: 'a post',
        type: 'text',
        places: [
          { name: 'Bardini', location: { lat: 43.763, lng: 11.261 } },
          // Already in the plan: the same spot as a stop.
          { name: 'The cathedral', location: { lat: 43.7731, lng: 11.256 } },
          { name: 'Nowhere' },
        ],
      },
      {
        id: 'w2',
        content: 'added',
        type: 'text',
        addedToPlan: true,
        places: [{ name: 'Done', location: { lat: 43.76, lng: 11.26 } }],
      },
    ];
    return trip;
  };

  it('shows saved places that are not in the plan, without fitting to them', () => {
    const model = buildMapModel(saved(), options());
    expect(model.pins.filter((p) => p.kind === 'saved').map((p) => p.name)).toEqual(['Saved place: Bardini']);
    expect(model.savedCount).toBe(1);
    expect(model.tripPoints).toHaveLength(5);
    const hidden = buildMapModel(saved(), options({ showSaved: false }));
    expect(hidden.pins.some((p) => p.kind === 'saved')).toBe(false);
    expect(hidden.savedCount).toBe(1);
  });

  it('draws suggestions with a position, marking the active one', () => {
    const model = buildMapModel(
      sampleItinerary(),
      options({
        preview: {
          source: 'search',
          activeId: 'b',
          places: [
            placeSummary({ id: 'a', name: 'First' }),
            placeSummary({ id: 'b', name: 'Second' }),
            placeSummary({ id: 'a', name: 'First again' }),
            placeSummary({ id: 'c', name: 'No position', location: undefined }),
          ],
        },
      }),
    );
    expect(
      model.pins.filter((p) => p.kind === 'preview').map((p) => [p.name, p.kind === 'preview' && p.active]),
    ).toEqual([
      ['Search result: First', false],
      ['Search result: Second', true],
    ]);
  });
});

describe('an imported place that nothing on the map was matched to', () => {
  const terrace = { name: 'Boboli terrace', location: { lat: 43.7626, lng: 11.2486 } };
  const pins = (unmatched: ExtractedPlace[]) =>
    buildMapModel(
      sampleItinerary(),
      options({ withholdGoogle: true, preview: { source: 'import', places: [], unmatched } }),
    ).pins.filter((pin) => pin.kind === 'preview');

  it('is where its own file puts it, and says so', () => {
    expect(pins([terrace, terrace])).toMatchObject([
      { name: 'Imported place, not matched: Boboli terrace', title: 'Boboli terrace', at: terrace.location },
    ]);
  });

  it('is left out without a position', () => {
    expect(pins([{ name: 'Somewhere' }])).toEqual([]);
  });
});

describe('initialView', () => {
  it('opens on the stops, then the destination, then the world', () => {
    const trip = sampleItinerary();
    expect(initialView(buildMapModel(trip, options()), trip)).toMatchObject({ zoom: 13 });
    const empty = sampleItinerary({ days: [] });
    expect(initialView(buildMapModel(empty, options()), empty)).toEqual({ center: empty.center, zoom: 12 });
    delete empty.center;
    expect(initialView(buildMapModel(empty, options()), empty).zoom).toBe(2);
  });
});
