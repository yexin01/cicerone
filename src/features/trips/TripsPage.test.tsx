import { QueryClientProvider } from '@tanstack/react-query';
import { act as update, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { v1Trip } from '../../../shared/__fixtures__/v1-trip.ts';
import { API_PATHS } from '../../../shared/api.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { Toaster } from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  createTestQueryClient,
  publicConfig,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import type { Session } from '../auth/index.ts';
import { useCloudStore } from '../auth/runtime.ts';
import { IDLE_STATUS } from '../auth/sync/status.ts';
import { TripsPage } from './index.ts';

const account = vi.hoisted((): { session: Session } => ({
  session: { status: 'signed-out', user: null },
}));
vi.mock('../auth/index.ts', async (original) => ({
  ...(await original<object>()),
  useSession: () => account.session,
}));

const server = setupMswServer();

beforeEach(() => {
  resetDataLayer();
  account.session = { status: 'signed-out', user: null };
  useCloudStore.setState(IDLE_STATUS, true);
  window.history.replaceState(null, '', '/trips');
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function open() {
  const user = userEvent.setup();
  const view = render(
    <StrictMode>
      <QueryClientProvider client={createTestQueryClient()}>
        <TripsPage />
        <Toaster />
      </QueryClientProvider>
    </StrictMode>,
  );
  return { user, ...view };
}

const add = (overrides: Partial<Itinerary>) =>
  useTripsStore.getState().createTrip(sampleItinerary(overrides));
const titles = () => Object.values(useTripsStore.getState().trips).map((trip) => trip.title);

const on = (date: string, extra: Partial<Itinerary> = {}): Partial<Itinerary> => ({
  startDate: date,
  durationDays: 1,
  days: [{ date, dayNumber: 1, activities: [] }],
  ...extra,
});

const names = (label: string) =>
  within(screen.getByRole('list', { name: label }))
    .getAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent);

it('invites planning or restoring when there is nothing', () => {
  open();
  expect(screen.getByText('No trips yet')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Plan a trip' })).toHaveAttribute('href', '/plan');
  expect(screen.getByRole('button', { name: 'Restore a backup' })).toBeVisible();
});

describe('with accounts', () => {
  const withAccounts = () => {
    const base = publicConfig('openData');
    server.use(
      http.get(url(API_PATHS.config), () =>
        HttpResponse.json({
          ...base,
          features: { ...base.features, supabase: true },
          supabase: { url: 'https://accounts.test', anonKey: 'anon' },
        }),
      ),
    );
  };
  const signIn = () => {
    account.session = { status: 'signed-in', user: { id: 'u1' } };
  };
  const sync = (patch: object) => update(() => useCloudStore.setState(patch));

  it('tells someone who is signed out that their trips may be in the account', async () => {
    withAccounts();
    open();
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeVisible();
    expect(screen.getByText(/Signed in before\?/)).toBeVisible();
  });

  it('does not call the list empty before the account has answered', async () => {
    withAccounts();
    account.session = { status: 'loading', user: null };
    const early = open();
    expect(screen.queryByText('No trips yet')).not.toBeInTheDocument();
    early.unmount();
    signIn();
    open();
    sync({ state: 'syncing' });
    expect(screen.queryByText('No trips yet')).not.toBeInTheDocument();
    expect(screen.getByText('Getting the trips in your account')).toBeVisible();

    sync({ state: 'error', error: 'The account could not be reached.' });
    expect(screen.queryByText('No trips yet')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The account could not be reached.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();

    sync({ state: 'offline', error: null });
    expect(screen.getByRole('alert')).toHaveTextContent(/offline/);

    sync({ state: 'synced', lastSyncedAt: '2026-05-01T12:00:00Z' });
    expect(screen.getByText('No trips yet')).toBeVisible();
    // nor is it called unknown when only the latest check failed
    sync({ state: 'error', error: 'The account could not be reached.' });
    expect(screen.getByText('No trips yet')).toBeVisible();
  });

  it('says where the trips are', () => {
    add({ title: 'Florence' });
    const view = open();
    expect(screen.getByText(/^Saved in this browser\. A backup/)).toBeVisible();
    view.unmount();
    signIn();
    open();
    expect(screen.getByText(/^Saved in this browser and in your account\./)).toBeVisible();
  });
});

describe('covers', () => {
  const COMMONS = 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Rome.jpg/800px-Rome.jpg';

  it('credit the picture from Wikimedia Commons with a link to its page', () => {
    add({ title: 'Rome', coverImageUrl: COMMONS });
    const { container } = open();
    expect(container.querySelector('img')).toHaveAttribute('src', COMMONS);
    expect(screen.getByRole('link', { name: /Wikimedia Commons/ })).toHaveAttribute(
      'href',
      'https://commons.wikimedia.org/wiki/File:Rome.jpg',
    );
  });

  // a trip file or a shared link can name any address, and loading it tells that server who asked
  it('do not load a picture from anywhere else', () => {
    add({ title: 'Rome', coverImageUrl: 'https://tracker.example/pixel.png' });
    const { container } = open();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByRole('link', { name: /Wikimedia/ })).not.toBeInTheDocument();
  });
});

describe('the list', () => {
  it('groups by the date at each destination', () => {
    // late on 5 May in UTC: the 6th in Auckland, still the 5th in New York
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-05T23:30:00Z'));
    const now = add(on('2026-05-06', { title: 'Auckland', timeZone: 'Pacific/Auckland' }));
    const next = add(on('2026-05-06', { title: 'New York', timeZone: 'America/New_York' }));
    const past = add(on('2026-04-01', { title: 'April', timeZone: 'UTC' }));
    open();
    expect(names('Your trips, happening now')).toEqual(['Auckland']);
    expect(names('Your trips, upcoming')).toEqual(['New York']);
    expect(names('Your trips, past')).toEqual(['April']);
    expect(screen.getByText('Tomorrow')).toBeVisible();
    for (const [link, id] of [
      ['Today on Auckland', now],
      ['Get ready for New York', next],
      ['Recap of April', past],
    ]) {
      expect(screen.getByRole('link', { name: link })).toHaveAttribute('href', `/trip/${id}/today`);
    }
  });

  it('can be searched and sorted', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-01T12:00:00Z'));
    add(on('2026-07-01', { title: 'Zermatt', destination: 'Switzerland' }));
    add(on('2026-08-01', { title: 'Amalfi', destination: 'Italy' }));
    add(on('2026-09-01', { title: 'Málaga', destination: 'Spain' }));
    const { user } = open();
    expect(names('Your trips, upcoming')).toEqual(['Zermatt', 'Amalfi', 'Málaga']);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'name');
    expect(names('Your trips, upcoming')).toEqual(['Amalfi', 'Málaga', 'Zermatt']);
    const search = screen.getByRole('searchbox', { name: 'Search trips' });
    await user.type(search, 'malaga');
    expect(names('Your trips, upcoming')).toEqual(['Málaga']);
    await user.clear(search);
    await user.type(search, 'italy');
    expect(names('Your trips, upcoming')).toEqual(['Amalfi']);
    await user.type(search, 'zzz');
    expect(screen.getByText('No trips match')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Show all trips' }));
    expect(names('Your trips, upcoming')).toHaveLength(3);
  });
});

describe('a trip', () => {
  const act = async (user: ReturnType<typeof userEvent.setup>, trip: string, action: string) => {
    await user.click(screen.getByRole('button', { name: `Actions for ${trip}` }));
    await user.click(screen.getByRole('menuitem', { name: action }));
  };

  it('can be renamed', async () => {
    add({ title: 'Florence' });
    const { user } = open();
    await act(user, 'Florence', 'Rename');
    const dialog = screen.getByRole('dialog', { name: 'Rename trip' });
    const box = within(dialog).getByRole('textbox', { name: 'Trip name' });
    await user.clear(box);
    await user.click(within(dialog).getByRole('button', { name: 'Save name' }));
    expect(box).toHaveAccessibleDescription('Give the trip a name.');
    await user.type(box, 'Honeymoon{Enter}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Honeymoon' })).toBeVisible();
    expect(titles()).toEqual(['Honeymoon']);
  });

  it('can be duplicated, and the copy gets the focus', async () => {
    add({ title: 'Florence' });
    const { user } = open();
    await act(user, 'Florence', 'Duplicate');
    expect(screen.getByRole('link', { name: 'Florence (copy)' })).toHaveFocus();
    expect(titles().sort()).toEqual(['Florence', 'Florence (copy)']);
  });

  it('can be deleted and brought back, without losing the keyboard', async () => {
    add({ title: 'Florence' });
    const { user } = open();
    await act(user, 'Florence', 'Delete');
    expect(useTripsStore.getState().order).toEqual([]);
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByRole('link', { name: 'Florence' })).toHaveFocus();
  });
});

it('says when the browser cannot keep the trips, and offers a copy', () => {
  add({ title: 'Florence' });
  useTripsStore.setState({ persistError: { kind: 'quota', message: 'This browser is out of space.' } });
  open();
  expect(screen.getByText('These trips are not safely saved')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Download a backup now' })).toBeVisible();
});

describe('backups', () => {
  const file = (content: unknown, name = 'trips.json') =>
    new File([typeof content === 'string' ? content : JSON.stringify(content)], name, {
      type: 'application/json',
    });
  const restore = (user: ReturnType<typeof userEvent.setup>, chosen: File) =>
    user.upload(screen.getByLabelText('Backup file'), chosen);

  async function downloaded(user: ReturnType<typeof userEvent.setup>): Promise<string> {
    let saved: Blob | undefined;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      saved = blob;
      return 'blob:backup';
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await user.click(screen.getByRole('button', { name: 'Backup' }));
    await user.click(screen.getByRole('menuitem', { name: 'Download a backup' }));
    return saved!.text();
  }

  it('brings every trip back from its own backup, once', async () => {
    add({ title: 'Florence' });
    add({ id: 'trip-2', title: 'Kyoto', destination: 'Kyoto' });
    const { user } = open();
    const backup = await downloaded(user);
    expect(JSON.parse(backup)).toMatchObject({ app: 'cicerone', kind: 'trip-backup', version: 1 });

    await restore(user, file(backup));
    expect(await screen.findByText('Nothing new to restore')).toBeInTheDocument();
    expect(titles()).toHaveLength(2);

    for (const id of [...useTripsStore.getState().order]) useTripsStore.getState().deleteTrip(id);
    await restore(user, file(backup));
    await waitFor(() => expect(titles().sort()).toEqual(['Florence', 'Kyoto']));
  });

  it('keeps both when the trip has changed since the backup', async () => {
    const id = add({ title: 'Florence' });
    const { user } = open();
    const backup = await downloaded(user);
    useTripsStore.getState().applyOps(id, [{ op: 'update_trip', patch: { totalBudget: 9999 } }], {
      source: 'user',
    });

    await restore(user, file(backup));
    await waitFor(() => expect(titles().sort()).toEqual(['Florence', 'Florence (from backup)']));
    // and a second time changes nothing
    await restore(user, file(backup));
    expect(await screen.findByText('Nothing new to restore')).toBeInTheDocument();
    expect(titles()).toHaveLength(2);
  });

  it('reads the saved list of the first version and counts what it cannot', async () => {
    const { user } = open();
    await restore(user, file([v1Trip, { nonsense: true }, 7]));
    expect(await screen.findByText('Restored 1 trip')).toBeInTheDocument();
    expect(screen.getByText('2 entries could not be read')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Roman Holiday' })).toBeVisible();
    await restore(user, file([v1Trip]));
    expect(await screen.findByText('Nothing new to restore')).toBeInTheDocument();
    expect(titles()).toEqual(['Roman Holiday']);
  });

  it('brings back a backup of any size this browser could have written', async () => {
    const day = { date: '2026-05-04', dayNumber: 1, activities: [] };
    const many = Array.from({ length: 620 }, (_, i) => ({
      ...v1Trip,
      id: `trip-${i}`,
      title: `Trip ${i}`,
      startDate: '2026-05-04',
      days: [day],
    }));
    const { user } = open();
    await restore(user, file(many));
    expect(await screen.findByText('Restored 620 trips')).toBeInTheDocument();
  });

  it.each([
    ['text that is not JSON', '{"trips": [', /could not be read/],
    ['another kind of file', { name: 'package' }, /does not hold Cicerone trips/],
    ['a newer backup', { app: 'cicerone', kind: 'trip-backup', version: 2, trips: [] }, /newer version/],
    ['an empty backup', { app: 'cicerone', kind: 'trip-backup', version: 1, trips: [] }, /holds no trips/],
  ])('says what is wrong with %s', async (_, content, message) => {
    const { user } = open();
    await restore(user, file(content));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(useTripsStore.getState().order).toEqual([]);
  });

  it('never lets a day that does not exist into the list', async () => {
    const { user } = open();
    const impossible = { date: '2026-02-30', dayNumber: 1, activities: [] };
    await restore(user, file([{ ...v1Trip, startDate: '2026-02-30', days: [impossible] }]));
    await waitFor(() => expect(titles()).toEqual(['Roman Holiday']));
    const [trip] = Object.values(useTripsStore.getState().trips);
    expect(trip!.days.map((day) => day.date)).not.toContain('2026-02-30');
    expect(trip!.startDate).not.toBe('2026-02-30');
  });
});
