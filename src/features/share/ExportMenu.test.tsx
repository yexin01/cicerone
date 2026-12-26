import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Itinerary } from '../../../shared/schemas.ts';
import { Toaster } from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  createQueryWrapper,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
} from '../../test/msw/server.ts';
import { ExportMenu } from './index.ts';
import { printRequested, printStarted } from './model/printRequest.ts';
import { googleTrip, PRIVATE, privateTrip } from './testing/trips.ts';

setupMswServer();

const saved: Array<{ name: string; blob: Blob }> = [];

beforeEach(() => {
  resetDataLayer();
  window.history.replaceState({}, '', '/');
  printStarted();
  saved.length = 0;
  let last = new Blob();
  Object.assign(URL, {
    createObjectURL: (blob: Blob) => ((last = blob), 'blob:test'),
    revokeObjectURL: () => {},
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, blob: last });
  });
});
afterEach(() => {
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
});

const text = (blob: Blob) =>
  new Promise<string>((done) => {
    const reader = new FileReader();
    reader.onload = () => done(typeof reader.result === 'string' ? reader.result : '');
    reader.readAsText(blob);
  });

function setUp(trip: Itinerary = sampleItinerary()) {
  const id = useTripsStore.getState().createTrip(trip);
  const user = userEvent.setup();
  render(<ExportMenu tripId={id} />, { wrapper: createQueryWrapper() });
  const open = () => user.click(screen.getByRole('button', { name: 'Export' }));
  const pick = async (name: RegExp | string) => {
    await open();
    await user.click(screen.getByRole('menuitem', { name }));
  };
  return { id, user, open, pick };
}

describe('files', () => {
  it.each([
    ['Calendar (.ics)', 'two-days-in-florence.ics', 'text/calendar', 'BEGIN:VCALENDAR'],
    ['Text file (.md)', 'two-days-in-florence.md', 'text/markdown', '# Two days in Florence'],
    ['Trip file (.json)', 'two-days-in-florence.json', 'application/json', '"destination": "Florence"'],
  ])('%s is saved with its name and type', async (item, name, type, content) => {
    const { pick } = setUp();
    await pick(item);
    await waitFor(() => expect(saved.map((f) => f.name)).toEqual([name]));
    expect(saved[0]?.blob.type).toContain(type);
    expect(await text(saved[0]?.blob ?? new Blob())).toContain(content);
  });

  it.each([
    ['GPX', 'gpx', 'application/gpx+xml', '<gpx'],
    ['KML', 'kml', 'application/vnd.google-earth.kml+xml', '<kml'],
    ['GeoJSON', 'geojson', 'application/geo+json', '"FeatureCollection"'],
  ])('%s is saved from the map files dialog', async (label, ending, type, content) => {
    const { pick, user } = setUp();
    await pick('GPX, KML or GeoJSON…');
    const dialog = await screen.findByRole('dialog', { name: 'Files for map apps' });
    await user.click(within(dialog).getByRole('button', { name: `Download ${label}` }));
    expect(saved.map((f) => f.name)).toEqual([`two-days-in-florence.${ending}`]);
    expect(saved[0]?.blob.type).toBe(type);
    expect(await text(saved[0]?.blob ?? new Blob())).toContain(content);
    expect(within(dialog).getByRole('status')).toHaveTextContent(`two-days-in-florence.${ending}`);
  });

  it('keeps the owner’s notes in their own trip file', async () => {
    const { pick } = setUp(privateTrip());
    await pick('Trip file (.json)');
    expect(await text(saved[0]?.blob ?? new Blob())).toContain(PRIVATE.note);
  });

  it('copies the plan as text a chat shows as it is', async () => {
    const { pick } = setUp();
    await pick('Copy as text');
    const copied = await window.navigator.clipboard.readText();
    expect(copied).toMatch(/^Two days in Florence\n/);
    expect(copied).not.toMatch(/\*\*|^#/m);
    expect(saved).toHaveLength(0);
  });

  it('says what of the traveler’s own is in the copied text, and where to leave it out', async () => {
    const { pick, open } = setUp(privateTrip());
    render(<Toaster />);
    await pick('Copy as text');
    const copied = await window.navigator.clipboard.readText();
    for (const own of [PRIVATE.reference, PRIVATE.stay, PRIVATE.note, '€987.65']) {
      expect(copied).toContain(own);
    }
    expect(
      await screen.findByText(
        'It includes booking references, where you stay, your notes, what you paid, and your budget. To send the plan without that, use Share.',
      ),
    ).toBeInTheDocument();
    await open();
    for (const name of ['Copy as text', 'Text file (.md)', 'Print or save as PDF']) {
      expect(screen.getByRole('menuitem', { name })).toHaveAccessibleDescription(
        /^Text, files and printouts keep your notes and bookings/,
      );
    }
  });

  it('saves the text file when copying is not allowed', async () => {
    const { pick } = setUp();
    vi.spyOn(window.navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    await pick('Copy as text');
    expect(saved.map((f) => f.name)).toEqual(['two-days-in-florence.md']);
  });
});

describe('Google Maps and Google content', () => {
  it('links each day as a route', async () => {
    const { pick } = setUp();
    await pick('Google Maps day by day…');
    const dialog = await screen.findByRole('dialog', { name: 'Google Maps day by day' });
    const links = within(dialog).getAllByRole('link', { name: /Open in Google Maps/ });
    expect(links).toHaveLength(2);
    expect(links[0]?.getAttribute('href')).toContain('https://www.google.com/maps/dir/');
    expect(links[0]?.getAttribute('href')).not.toContain('Lungarno');
  });

  it('says how many stops of a long day did not fit in a route', async () => {
    const trip = sampleItinerary();
    const day = trip.days[0];
    const stop = day?.activities[0];
    if (!day || !stop) throw new Error('no stop');
    day.activities = Array.from({ length: 14 }, (_, i) => ({
      ...stop,
      id: `s${i}`,
      coordinates: { lat: 43.7 + i / 1000, lng: 11.25 },
    }));
    const { pick } = setUp(trip);
    await pick('Google Maps day by day…');
    const dialog = await screen.findByRole('dialog', { name: 'Google Maps day by day' });
    expect(dialog).toHaveTextContent('3 stops of this day are not on it');
  });

  it('says before downloading how many stops a map file will lack', async () => {
    const { pick } = setUp(googleTrip());
    await pick('GPX, KML or GeoJSON…');
    const dialog = await screen.findByRole('dialog', { name: 'Files for map apps' });
    expect(dialog).toHaveTextContent('1 of 5 stops has no location that can go into a file');
    expect(dialog).toHaveTextContent('Google Maps may not be saved to files');
  });

  it('hides map files when none would have anything in it, and points to the day links', async () => {
    const trip = sampleItinerary();
    for (const [i, stop] of trip.days.flatMap((d) => d.activities).entries()) {
      stop.place = { provider: 'google', id: `ChIJ${i}`, name: 'n' };
    }
    const { open } = setUp(trip);
    await open();
    expect(screen.queryByRole('menuitem', { name: /GPX/ })).not.toBeInTheDocument();
    expect(screen.getByText(/may not be saved to map files: use the day links/)).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Google Maps day by day…' })).toBeEnabled();
  });
});

it('offers no calendar or map export for a trip without stops', async () => {
  const trip = sampleItinerary();
  const { open } = setUp({ ...trip, days: trip.days.map((d) => ({ ...d, activities: [] })) });
  await open();
  for (const name of [/Calendar/, /Google Maps/, /GPX/]) {
    expect(screen.getByRole('menuitem', { name })).toHaveAttribute('aria-disabled', 'true');
  }
  expect(screen.getByRole('menuitem', { name: 'Trip file (.json)' })).not.toHaveAttribute('aria-disabled');
});

it('does not call a shared plan the reader’s own', async () => {
  const id = useTripsStore.getState().openEphemeralTrip(sampleItinerary());
  const user = userEvent.setup();
  render(<ExportMenu tripId={id} />, { wrapper: createQueryWrapper() });
  await user.click(screen.getByRole('button', { name: 'Export' }));
  expect(screen.getByText('Files and printouts hold what the sender shared.')).toBeInTheDocument();
});

it('names the calendar entries of a shared trip the same every time it is opened', async () => {
  const uids: string[][] = [];
  for (const opening of [1, 2]) {
    useTripsStore.setState(useTripsStore.getInitialState());
    const id = useTripsStore.getState().openEphemeralTrip(sampleItinerary());
    const { unmount } = render(<ExportMenu tripId={id} />, { wrapper: createQueryWrapper() });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Export' }));
    await user.click(screen.getByRole('menuitem', { name: 'Calendar (.ics)' }));
    await waitFor(() => expect(saved).toHaveLength(opening));
    uids.push((await text(saved[opening - 1]!.blob)).match(/^UID:.*$/gm) ?? []);
    unmount();
  }
  expect(uids[0]).toHaveLength(7);
  expect(uids[1]).toEqual(uids[0]);
});

it('opens the print page and asks it to print', async () => {
  const { id, pick } = setUp();
  await pick('Print or save as PDF');
  expect(window.location.pathname).toBe(`/trip/${id}/print`);
  expect(printRequested(id)).toBe(true);
});
