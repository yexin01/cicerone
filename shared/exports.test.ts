import { describe, expect, it } from 'vitest';
import type { Itinerary } from './schemas.ts';
import { act, leg, option, trip } from './__fixtures__/builders.ts';
import { toGeoJson, toGpx, toKml, toMarkdown, toPlainText, toPrintModel } from './exports.ts';

/** A strict little checker: balanced tags, quoted attributes, no stray `<` or `&`, legal characters. */
function assertWellFormed(xml: string): void {
  expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true);
  expect(xml).not.toMatch(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u);
  const body = xml.slice(xml.indexOf('\n') + 1);
  const entity = /&(?!(amp|lt|gt|quot|apos);)/;
  const tokens = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>|([^<]+)|(<)/g;
  const stack: string[] = [];
  let roots = 0;
  for (const [, closing, name, attributes, selfClosing, text, stray] of body.matchAll(tokens)) {
    expect(stray).toBeUndefined();
    if (text !== undefined) {
      expect(text).not.toMatch(entity);
      if (stack.length === 0) expect(text.trim()).toBe('');
      continue;
    }
    expect(attributes).not.toMatch(entity);
    if (closing) {
      expect(stack.pop()).toBe(name);
    } else {
      if (stack.length === 0) roots += 1;
      if (!selfClosing) stack.push(name!);
    }
  }
  expect(stack).toEqual([]);
  expect(roots).toBe(1);
}

const matches = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[1]);

const hostile = `Fish & "Chips" <Soho> 'n' ]]> \u0001\u000B\uFFFF\uD800 🍟`;

function sample(): Itinerary {
  return trip(
    [
      [
        act('a', '09:00', {
          title: hostile,
          description: 'Tom & Jerry <script>alert("x")</script>',
          location: 'A < B',
          coordinates: { lat: 43.76781234567, lng: 11.2553 },
        }),
        act('nowhere', '11:00', { title: 'Free time' }),
        act('b', '13:00', { title: 'Duomo', coordinates: { lat: 43.7731, lng: 11.256 } }),
      ],
      [act('c', '09:00')],
      [act('d', '10:00', { title: 'Boboli', coordinates: { lat: 43.7625, lng: 11.2486 } })],
    ],
    { title: 'Florence & Friends', summary: '<3 days' },
  );
}

describe('toGeoJson', () => {
  it('has a point per located stop, longitude first, and counts the others', () => {
    const { content, skipped } = toGeoJson(sample());
    expect(skipped).toBe(2);
    const json = JSON.parse(content) as {
      type: string;
      features: Array<{ type: string; geometry: unknown; properties: Record<string, unknown> }>;
    };
    expect(json.type).toBe('FeatureCollection');
    expect(json.features).toHaveLength(3);
    expect(json.features[0]).toMatchObject({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [11.2553, 43.767812] },
      properties: { name: hostile, day: 1, date: '2026-05-04', time: '09:00', location: 'A < B' },
    });
    expect(json.features[2]!.properties).toMatchObject({ name: 'Boboli', day: 3 });
  });

  it('is an empty collection for a trip without coordinates', () => {
    const { content, skipped } = toGeoJson(trip([[act('a', '09:00')], []]));
    expect((JSON.parse(content) as { features: unknown[] }).features).toEqual([]);
    expect(skipped).toBe(1);
  });
});

describe('toGpx', () => {
  const { content, skipped } = toGpx(sample());

  it('is well-formed GPX 1.1 with escaped text', () => {
    assertWellFormed(content);
    expect(content).toContain(
      '<gpx version="1.1" creator="Cicerone" xmlns="http://www.topografix.com/GPX/1/1">',
    );
    expect(content).toContain(
      '<name>Fish &amp; &quot;Chips&quot; &lt;Soho&gt; &apos;n&apos; ]]&gt;  🍟</name>',
    );
    expect(content).toContain('Tom &amp; Jerry &lt;script&gt;');
    expect(content).toContain('<name>Florence &amp; Friends</name><desc>&lt;3 days</desc>');
  });

  it('has a waypoint per located stop and a route per day that has one', () => {
    expect(skipped).toBe(2);
    expect(matches(content, /<wpt lat="([^"]+)" lon="[^"]+">/g)).toEqual(['43.767812', '43.7731', '43.7625']);
    expect(matches(content, /<rte><name>([^<]*)<\/name>/g)).toEqual(['Day 1', 'Day 3']);
    expect(matches(content, /<number>(\d+)<\/number>/g)).toEqual(['1', '3']);
    expect(content.match(/<rtept /g)).toHaveLength(3);
    // The schema fixes the order: metadata, waypoints, then routes.
    expect(content.lastIndexOf('<wpt ')).toBeLessThan(content.indexOf('<rte>'));
    expect(content.indexOf('<metadata>')).toBeLessThan(content.indexOf('<wpt '));
  });

  it('is still valid for an empty trip', () => {
    assertWellFormed(toGpx(trip([])).content);
  });

  it('has no longitude of 180, which GPX does not allow', () => {
    const lons = (lng: number) => {
      const stop = act('a', '09:00', { coordinates: { lat: -16.8, lng } });
      return matches(toGpx(trip([[stop]])).content, /<wpt lat="[^"]+" lon="([^"]+)">/g);
    };
    expect([180, 179.9999999, 179.99, -180].flatMap(lons)).toEqual(['-180', '-180', '179.99', '-180']);
  });
});

describe('toKml', () => {
  const { content, skipped } = toKml(sample());

  it('is well-formed KML with escaped text', () => {
    assertWellFormed(content);
    expect(content).toContain('<kml xmlns="http://www.opengis.net/kml/2.2">');
    expect(content).toContain('Fish &amp; &quot;Chips&quot; &lt;Soho&gt;');
    expect(content).not.toContain('<script>');
  });

  it('has a folder per day, each with its own style', () => {
    expect(skipped).toBe(2);
    expect(matches(content, /<Folder><name>([^<]*)<\/name>/g)).toEqual(['Day 1', 'Day 2', 'Day 3']);
    expect(matches(content, /<Style id="([^"]+)">/g)).toEqual(['day-1', 'day-2', 'day-3']);
    expect(matches(content, /<styleUrl>#([^<]+)<\/styleUrl>/g)).toEqual(['day-1', 'day-1', 'day-3']);
    expect(new Set(matches(content, /<color>([0-9a-f]{8})<\/color>/g)).size).toBe(3);
    expect(matches(content, /<coordinates>([^<]+)<\/coordinates>/g)).toEqual([
      '11.2553,43.767812,0',
      '11.256,43.7731,0',
      '11.2486,43.7625,0',
    ]);
  });
});

function planned(): Itinerary {
  return trip(
    [
      [
        act('a', '09:00', {
          title: 'Uffizi *gallery* [new](http://x.example)',
          description: '# not a heading\nsecond line',
          location: 'Piazzale degli Uffizi',
          durationMinutes: 90,
          estimatedCost: 50,
          tips: ['Go early'],
          userNotes: 'Ask for audio guide',
          leg: leg(option('walk', 12, { label: 'Walk', distanceMeters: 900 })),
          warnings: [
            { code: 'closed', severity: 'error', message: 'Closed on Mondays' },
            { code: 'hours_unknown', severity: 'info', message: 'Unknown hours' },
          ],
        }),
        act('b', '11:00', {
          title: 'Bus to Fiesole',
          type: 'transport',
          estimatedCost: 20,
          actualCost: 24,
          leg: leg(option('transit', 75, { label: 'Bus 7', source: 'osrm', cost: 3 })),
        }),
        act('c', '23:00', {
          title: 'Jazz',
          type: 'nightlife',
          durationMinutes: 120,
          priceDetail: { category: 'free' },
          leg: leg(option('walk', 5)),
        }),
      ],
      [],
    ],
    {
      travelers: 2,
      totalBudget: 60,
      summary: 'Art and jazz.',
      logistics: {
        arrival: { type: 'flight', location: 'FLR', time: '08:00', reference: 'AZ1' },
        departure: { type: 'train', location: '', time: '' },
        accommodation: { name: 'Casa Rosa', address: 'Via Rosa 1' },
      },
    },
  );
}

describe('toPrintModel', () => {
  const model = toPrintModel(planned());
  const [uffizi, bus, jazz] = model.days[0]!.rows;

  it('describes the trip', () => {
    expect(model).toMatchObject({
      title: 'Florence',
      subtitle: 'Florence · Mon, May 4 – Tue, May 5 · 2 travelers',
      summary: 'Art and jazz.',
      logistics: [
        { label: 'Arrival', value: 'flight · FLR · 08:00 · AZ1' },
        { label: 'Stay', value: 'Casa Rosa · Via Rosa 1' },
      ],
    });
    expect(model.days.map((d) => [d.dayNumber, d.dateLabel, d.rows.length])).toEqual([
      [1, 'Mon, May 4', 3],
      [2, 'Tue, May 5', 0],
    ]);
  });

  it('gives each row its time range, costs and travel to the next stop', () => {
    expect(uffizi).toMatchObject({
      time: '09:00 – 10:30',
      location: 'Piazzale degli Uffizi',
      cost: '€50',
      costIsEstimate: true,
      travelToNext: 'Walk · 12 min · 900 m (estimate)',
      notes: 'Ask for audio guide',
      warnings: ['Closed on Mondays'],
    });
    expect(uffizi!.mapsUrl).toContain('https://www.google.com/maps/search/?api=1');
    expect(bus).toMatchObject({
      cost: '€24',
      costIsEstimate: false,
      travelToNext: 'Bus 7 · 1 h 15 min · €3',
    });
    expect(jazz).toMatchObject({ time: '23:00 – 01:00 +1', cost: 'Free', costIsEstimate: false });
    // Nothing to travel to after the last stop.
    expect(jazz).not.toHaveProperty('travelToNext');
  });

  it('totals activities and transport like the budget does', () => {
    expect(model.days[0]!.cost).toBe('€77');
    expect(model.totals).toEqual({
      cost: '€77',
      perPerson: '€38.50',
      budget: '€60',
      overBudget: true,
    });
  });

  it('gives no total where nothing has a price', () => {
    const unpriced = toPrintModel(trip([[act('a', '09:00')]], { travelers: 2, totalBudget: 500 }));
    expect(unpriced.days[0]!.cost).toBe('');
    expect(unpriced.totals).toEqual({ cost: '', budget: '€500', overBudget: false });
    expect(toMarkdown(trip([[act('a', '09:00')]], { totalBudget: 500 }))).toMatch(/\*\*Budget:\*\* €500\n$/);
  });

  it('follows the locale and units asked for', () => {
    const local = toPrintModel(planned(), { locale: 'it', units: 'imperial' });
    expect(local.days[0]!.dateLabel).toBe('lun 4 mag');
    expect(local.days[0]!.rows[0]!.travelToNext).toContain('0.6 mi');
  });

  it('copes with a bare legacy trip', () => {
    const legacy = trip(
      [[act('a', '09:00', { title: '', durationMinutes: 0, transportToNext: 'Funicular' })]],
      {
        currency: '$',
        title: '',
        estimatedCost: 0,
      } as Partial<Itinerary>,
    );
    const printed = toPrintModel(legacy);
    expect(printed.title).toBe('Florence');
    expect(printed.days[0]!.rows[0]).toMatchObject({ title: 'Untitled stop', time: '09:00', cost: '' });
    expect(printed.totals).toEqual({ cost: '', overBudget: false });
    expect(toPrintModel(trip([])).days).toEqual([]);
  });
});

describe('toMarkdown', () => {
  const text = toMarkdown(planned());

  it('reads as a plan', () => {
    expect(text).toContain('# Florence\n\nFlorence · Mon, May 4 – Tue, May 5 · 2 travelers\n\nArt and jazz.');
    expect(text).toContain('- **Arrival:** flight · FLR · 08:00 · AZ1');
    expect(text).toContain('## Day 1 · Mon, May 4');
    expect(text).toContain('- **09:00 – 10:30** Uffizi');
    expect(text).toContain('· Piazzale degli Uffizi (about €50)');
    expect(text).toContain('  - Tip: Go early');
    expect(text).toContain('  - Notes: Ask for audio guide');
    expect(text).toContain('  - Check: Closed on Mondays');
    expect(text).toContain('  - Then: Walk · 12 min · 900 m (estimate)');
    expect(text).toContain('## Day 2 · Tue, May 5\n\nNothing planned yet.');
    expect(text).toContain('**Estimated total:** €77 · €38.50 per person · budget €60');
    expect(text.endsWith('\n')).toBe(true);
  });

  it('keeps stop text from becoming markup', () => {
    expect(text).toContain('Uffizi \\*gallery\\* \\[new\\](http://x.example)');
    expect(text).toContain('  - \\# not a heading second line');
    const tricky = toMarkdown(trip([[act('a', '09:00', { title: '<img src=x>', description: '1. one' })]]));
    expect(tricky).toContain('\\<img src=x\\>');
    expect(tricky).toContain('  - 1\\. one');
  });

  it('copes with an empty trip', () => {
    expect(toMarkdown(trip([]))).toBe('# Florence\n\nFlorence · Mon, May 4\n');
  });
});

describe('toPlainText', () => {
  it('says the same without any markup', () => {
    const text = toPlainText(planned());
    expect(text).toContain('Florence\n\nFlorence · Mon, May 4 – Tue, May 5 · 2 travelers');
    expect(text).toContain('- Arrival: flight · FLR · 08:00 · AZ1');
    expect(text).toContain(
      '\n\nDay 1 · Mon, May 4\n\n- 09:00 – 10:30 Uffizi *gallery* [new](http://x.example) · ',
    );
    expect(text).toContain('  - # not a heading second line');
    expect(text).toContain('Estimated total: €77 · €38.50 per person · budget €60');
    expect(text).not.toMatch(/\*\*|\\|^#/m);
  });
});
