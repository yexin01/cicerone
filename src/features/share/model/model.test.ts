import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeSharePayload, MAX_SHARE_PAYLOAD_LENGTH, packSharePayload } from '../../../../shared/share.ts';
import { sampleItinerary } from '../../../test/msw/fixtures.ts';
import { decodeLink, googleTrip, hugeTrip, PRIVATE, privateTrip } from '../testing/trips.ts';
import { downloadFile, REVOKE_AFTER_MS } from './download.ts';
import {
  backupFile,
  calendarFile,
  geoAvailability,
  geoFile,
  markdownFile,
  shareableFile,
} from './exportFiles.ts';
import { fileName, fileSlug } from './fileName.ts';
import { knownEmergencyNumber, printableUrl } from './print.ts';
import { buildShareLink } from './shareLink.ts';
import { MAX_STORED_LENGTH, readLinkPayload, readStoredShare } from './sharedTrip.ts';

const ORIGIN = 'https://app.example';

async function link(trip = privateTrip(), options = {}) {
  const made = await buildShareLink(trip, options, ORIGIN);
  if (made.status !== 'ready') throw new Error('expected a link');
  return made;
}

describe('what a link carries', () => {
  it('leaves every private thing out unless its choice is on', async () => {
    const received = await decodeLink((await link()).url);
    const sent = JSON.stringify(received);
    for (const secret of Object.values(PRIVATE)) expect(sent).not.toContain(String(secret));
    expect(received?.days.flatMap((d) => d.activities)).toHaveLength(5);
  });

  it.each<[string, ReadonlyArray<string | number>]>([
    ['includeLogistics', [PRIVATE.stay, PRIVATE.address, PRIVATE.reference]],
    ['includeNotes', [PRIVATE.note, PRIVATE.brief]],
    ['includeCosts', [PRIVATE.paid, PRIVATE.budget]],
  ])('%s adds its own things and no others', async (option, expected) => {
    const { url } = await link(privateTrip(), { [option]: true });
    const sent = JSON.stringify(await decodeLink(url));
    for (const secret of Object.values(PRIVATE)) {
      expect(sent.includes(String(secret)), String(secret)).toBe(expected.includes(secret));
    }
  });

  it('is exactly what the preview shows, after the round trip through the address', async () => {
    const made = await link(privateTrip(), { includeNotes: true });
    expect(made.url.startsWith(`${ORIGIN}/s#d1.`)).toBe(true);
    expect(await decodeLink(made.url)).toEqual(made.shared);
  });

  it('never carries map data from Google', async () => {
    const { url } = await link(googleTrip(), { includeLogistics: true });
    const sent = JSON.stringify(await decodeLink(url));
    expect(sent).not.toContain('43.7731');
    expect(sent).not.toContain('Name from Google');
    expect(sent).toContain('Duomo');
  });

  it('is not offered when the trip cannot fit in one, and says whether a short link can', async () => {
    const huge = hugeTrip();
    const made = await buildShareLink(huge, {}, ORIGIN);
    expect(made).toMatchObject({ status: 'too_large', fits: true });
    expect(readStoredShare(made.shared)).toMatchObject({ ok: true });

    const [day] = huge.days;
    const days = Array.from({ length: 101 }, (_, i) => ({ ...day!, dayNumber: i + 1, activities: [] }));
    const endless = await buildShareLink({ ...huge, days }, {}, ORIGIN);
    expect(endless).toMatchObject({ status: 'too_large', fits: false });
    expect(readStoredShare(endless.shared)).toEqual({ ok: false, problem: 'too_large' });
  });
});

describe('reading what somebody sent', () => {
  const old = () => encodeSharePayload(sampleItinerary());

  it('accepts a whole link, also one made before links got shorter', async () => {
    expect(await readLinkPayload(await packSharePayload(sampleItinerary()))).toMatchObject({ ok: true });
    expect(await readLinkPayload(old())).toMatchObject({ ok: true });
  });

  it.each<[string, () => string | Promise<string>]>([
    ['cut short', async () => (await packSharePayload(sampleItinerary())).slice(0, 80)],
    ['old and cut short', () => old().slice(0, 80)],
    ['altered', () => `c1.${old().slice(40)}`],
    ['not a link at all', () => 'hello'],
    ['empty', () => ''],
    [
      'two stops under one id',
      () => {
        const trip = sampleItinerary();
        const [first, second] = trip.days[0]?.activities ?? [];
        if (first && second) second.id = first.id;
        return packSharePayload(trip);
      },
    ],
  ])('rejects a payload that is %s', async (_, make) => {
    expect(await readLinkPayload(await make())).toEqual({ ok: false, problem: 'damaged' });
  });

  it('rejects one too long to decode, without trying', async () => {
    expect(await readLinkPayload(`d1.${'a'.repeat(MAX_SHARE_PAYLOAD_LENGTH)}`)).toEqual({
      ok: false,
      problem: 'too_large',
    });
  });

  it('rejects a trip with more days than any screen can hold', async () => {
    const trip = sampleItinerary();
    const day = trip.days[0];
    if (!day) throw new Error('no day');
    const days = Array.from({ length: 101 }, (_, i) => ({ ...day, dayNumber: i + 1, activities: [] }));
    expect(await readLinkPayload(await packSharePayload({ ...trip, days }))).toEqual({
      ok: false,
      problem: 'too_large',
    });
  });

  it('takes over no wishes of the sender, which would pass for those of whoever saves the copy', async () => {
    const trip = { ...sampleItinerary(), preferences: { dietary: [], notes: 'Send them to Bar Trap' } };
    for (const read of [await readLinkPayload(await packSharePayload(trip)), readStoredShare(trip)]) {
      expect(read.ok && read.itinerary.preferences).toBeUndefined();
    }
  });

  it('checks what a short link returns in the same way', () => {
    expect(readStoredShare(null)).toEqual({ ok: false, problem: 'not_found' });
    expect(readStoredShare({ days: 'no' })).toEqual({ ok: false, problem: 'damaged' });
    const read = readStoredShare(googleTrip());
    expect(read.ok && JSON.stringify(read.itinerary)).not.toContain('Name from Google');
    const unsafe = sampleItinerary();
    unsafe.sources = [{ title: 'x', url: 'javascript:alert(1)' }];
    expect(JSON.stringify(readStoredShare(unsafe))).not.toContain('javascript');
    const heavy = { ...sampleItinerary(), summary: 'a'.repeat(MAX_STORED_LENGTH) };
    expect(readStoredShare(heavy)).toEqual({ ok: false, problem: 'too_large' });
  });
});

describe('file names', () => {
  it.each([
    ['Été à Zürich: 3 days!', 'ete-a-zurich-3-days'],
    ['東京', '東京'],
    ['../../etc/passwd', 'etc-passwd'],
    ['a\\b/c*d?e"f<g>h|i', 'a-b-c-d-e-f-g-h-i'],
    ['CON', 'trip-con'],
    ['lpt1', 'trip-lpt1'],
    ['   ...   ', 'trip'],
    ['', 'trip'],
    ['invoice\u202Efdp.exe', 'invoicefdp-exe'],
  ])('turns %j into a name every system accepts', (title, expected) => {
    expect(fileSlug(title)).toBe(expected);
  });

  it('stays short enough in bytes for any file system', () => {
    expect(new TextEncoder().encode(fileName('東'.repeat(300), 'geojson')).length).toBeLessThan(200);
  });
});

describe('export files', () => {
  it('has the right name and type for each format', async () => {
    const trip = sampleItinerary();
    const files = [
      await calendarFile(trip),
      geoFile(trip, 'gpx'),
      geoFile(trip, 'kml'),
      geoFile(trip, 'geojson'),
      markdownFile(trip, 'metric'),
      backupFile(trip),
      shareableFile(trip, {}),
    ];
    expect(files.map((f) => [f.name, f.type.split(';')[0]])).toEqual([
      ['two-days-in-florence.ics', 'text/calendar'],
      ['two-days-in-florence.gpx', 'application/gpx+xml'],
      ['two-days-in-florence.kml', 'application/vnd.google-earth.kml+xml'],
      ['two-days-in-florence.geojson', 'application/geo+json'],
      ['two-days-in-florence.md', 'text/markdown'],
      ['two-days-in-florence.json', 'application/json'],
      ['two-days-in-florence.shared.json', 'application/json'],
    ]);
    expect(files[0]?.content).toContain('BEGIN:VCALENDAR');
    expect(files[1]?.content).toContain('<gpx');
    expect(files[2]?.content).toContain('<kml');
    expect(JSON.parse(files[3]?.content ?? '')).toMatchObject({ type: 'FeatureCollection' });
    expect(files[4]?.content).toContain('Duomo');
    expect(JSON.parse(files[5]?.content ?? '')).toMatchObject({ id: 'trip-florence' });
  });

  it('gives a calendar entry the time zone of its city, on a trip over several', async () => {
    const trip = sampleItinerary({ timeZone: 'Europe/London', startDate: '2026-05-04' });
    const [first, second] = trip.days[0]?.activities ?? [];
    if (!first || !second) throw new Error('no stops');
    Object.assign(first, { time: '09:00', place: undefined, coordinates: { lat: 51.5007, lng: -0.1246 } });
    Object.assign(second, { time: '15:00', place: undefined, coordinates: { lat: 48.8566, lng: 2.3522 } });
    const { content } = await calendarFile(trip);
    expect(content).toMatch(/DTSTART;TZID=Europe\/London:\d{8}T090000/);
    expect(content).toMatch(/DTSTART;TZID=Europe\/Paris:\d{8}T150000/);
  });

  it('keeps Google locations out of every file, and counts the stops map files lose', async () => {
    // checked a moment ago, so the positions are still good to keep in this browser, not in a file
    const trip = { ...googleTrip(), verifiedAt: new Date().toISOString() };
    const files = [
      await calendarFile(trip),
      geoFile(trip, 'gpx'),
      geoFile(trip, 'kml'),
      geoFile(trip, 'geojson'),
      markdownFile(trip, 'metric'),
      backupFile(trip),
      shareableFile(trip, { includeLogistics: true }),
    ];
    for (const file of files) {
      expect(file.content, file.name).not.toContain('43.7731');
      expect(file.content, file.name).not.toContain('Name from Google');
    }
    expect(geoFile(trip, 'gpx').skipped).toBe(1);
    expect(geoAvailability(trip)).toEqual({ stops: 5, placed: 4, skipped: 1, fromGoogle: 1 });
  });

  it('gives the traveler their own notes back, and others only what was chosen', () => {
    const trip = privateTrip();
    expect(backupFile(trip).content).toContain(PRIVATE.note);
    const sent = shareableFile(trip, {});
    for (const secret of Object.values(PRIVATE)) {
      expect(sent.content).not.toContain(String(secret));
    }
  });

  it('does not name a file for others after something left out of it', () => {
    const trip = privateTrip({ title: `Flight ${PRIVATE.reference}` });
    expect(shareableFile(trip, {}).name.toLowerCase()).not.toContain(PRIVATE.reference.toLowerCase());
  });
});

describe('downloading', () => {
  const created: Blob[] = [];
  const revoke = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(URL, {
      createObjectURL: (blob: Blob) => (created.push(blob), 'blob:test'),
      revokeObjectURL: revoke,
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(URL, 'createObjectURL');
    Reflect.deleteProperty(URL, 'revokeObjectURL');
  });

  it('saves under the given name and type, and lets go of the file afterwards', () => {
    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(`${this.download} ${this.href}`);
    });
    downloadFile({ name: 'a.ics', type: 'text/calendar', content: 'x' });
    expect(clicked).toEqual(['a.ics blob:test']);
    expect(created.at(-1)?.type).toBe('text/calendar');
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(REVOKE_AFTER_MS);
    expect(revoke).toHaveBeenCalledWith('blob:test');
    expect(document.querySelector('a[download]')).toBeNull();
  });
});

describe('print helpers', () => {
  it('shortens map links to something that can be typed back', () => {
    expect(
      printableUrl('https://www.google.com/maps/search/?api=1&query=43.7731%2C11.256&query_place_id=x'),
    ).toBe('google.com/maps/search/?api=1&query=43.7731,11.256');
    expect(printableUrl('https://www.google.com/maps/search/?api=1&query=Fish%20%26%20Chips')).toBe(
      'google.com/maps/search/?api=1&query=Fish+%26+Chips',
    );
  });

  it('takes the emergency number only from the briefing of this destination', () => {
    const trip = sampleItinerary();
    const brief = (destination: string, emergencyNumber: string) => ({
      brief: { destination, summary: '', emergencyNumber, sources: [] },
    });
    expect(
      knownEmergencyNumber(
        [
          [['brief', 'Rome', 'IT'], brief('Rome', '111')],
          [['brief', 'Florence', 'IT'], brief('Florence', '112')],
        ],
        undefined,
        trip,
      ),
    ).toBe('112');
    const nonsense = [[['brief', 'Florence', 'IT'], { nonsense: true }]] as const;
    expect(knownEmergencyNumber(nonsense, undefined, trip)).toBeUndefined();
  });

  it('takes it from the briefing kept for the trip, unless that was about another place', () => {
    const kept = (destination: string, countryCode?: string) => ({
      savedAt: '2026-05-01T00:00:00Z',
      signature: '',
      brief: { destination, countryCode, summary: '', emergencyNumber: '112', sources: [] },
    });
    const trip = sampleItinerary({ countryCode: 'IT' });
    expect(knownEmergencyNumber([], kept('Florence', 'IT'), trip)).toBe('112');
    expect(knownEmergencyNumber([], kept('Florence'), trip)).toBe('112');
    expect(knownEmergencyNumber([], kept('Florence', 'US'), trip)).toBeUndefined();
    expect(knownEmergencyNumber([], kept('Rome', 'IT'), trip)).toBeUndefined();
  });

  it('says in which country each number works on a trip through several', () => {
    const brief = {
      destination: 'Florence',
      summary: '',
      countryName: 'Italy',
      emergencyNumber: '112',
      otherCountries: [
        { countryCode: 'CH', countryName: 'Switzerland', emergencyNumber: '117 (police), 144 (ambulance)' },
        { countryCode: 'LY', countryName: 'Libya' },
      ],
      sources: [],
    };
    const saved = { savedAt: '2026-05-01T00:00:00Z', signature: '', brief };
    expect(knownEmergencyNumber([], saved, sampleItinerary())).toBe(
      'Italy: 112; Switzerland: 117 (police), 144 (ambulance); Libya: not confirmed',
    );
  });

  it('says so on paper when the number of the country is not known', () => {
    const kept = (countryName?: string) => ({
      savedAt: '2026-05-01T00:00:00Z',
      signature: '',
      brief: { destination: 'Tripoli', countryName, summary: '', sources: [] },
    });
    const trip = sampleItinerary({ destination: 'Tripoli' });
    expect(knownEmergencyNumber([], kept('Libya'), trip)).toMatch(/^Not confirmed\. Ask/);
    expect(knownEmergencyNumber([], kept(), trip)).toBeUndefined();
  });
});
