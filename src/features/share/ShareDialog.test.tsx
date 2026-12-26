import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { ConfirmHost } from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  createQueryWrapper,
  publicConfig,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import type { Session } from '../auth/index.ts';
import { ShareDialog } from './index.ts';
import { registerShareBackend, type ShareBackend } from './shareBackend.ts';
import { forgetLink } from './model/madeLinks.ts';
import { decodeLink, hugeTrip, PRIVATE, privateTrip } from './testing/trips.ts';

const account = vi.hoisted((): { session: Session } => ({
  session: { status: 'signed-out', user: null },
}));
vi.mock('../auth/index.ts', () => ({
  useSession: () => account.session,
  AuthDialog: () => <p>The sign-in dialog</p>,
}));

const server = setupMswServer();
const signIn = () => {
  account.session = { status: 'signed-in', user: { id: 'me' } };
};
let unregister = () => {};
let tripId = '';

beforeEach(() => {
  resetDataLayer();
  account.session = { status: 'signed-out', user: null };
});
afterEach(() => {
  unregister();
  unregister = () => {};
  forgetLink('me', tripId);
});

async function open(trip: Itinerary = privateTrip()) {
  tripId = useTripsStore.getState().createTrip(trip);
  const user = userEvent.setup();
  render(
    <>
      <ShareDialog tripId={tripId} open onOpenChange={() => {}} />
      <ConfirmHost />
    </>,
    { wrapper: createQueryWrapper() },
  );
  const dialog = within(screen.getByRole('dialog', { name: 'Share this trip' }));
  await dialog.findByRole('heading', { name: /^Day 1/ });
  return { user, dialog };
}

type Scope = Awaited<ReturnType<typeof open>>['dialog'];
const field = (dialog: Scope) => dialog.getByRole<HTMLInputElement>('textbox', { name: 'Share link' });
const linkOf = (dialog: Scope) => field(dialog).value;
/** The link for the choices as they are now; making it takes a moment. */
const linkReady = (dialog: Scope) => waitFor(() => expect(linkOf(dialog)).toContain('#d1.'));
const preview = (dialog: Scope) => dialog.getByRole('region', { name: 'What they will see' });

describe('the link that needs no account', () => {
  it('is there at once with everything private off, and each switch changes link and preview alike', async () => {
    const { user, dialog } = await open();
    for (const toggle of dialog.getAllByRole('switch')) expect(toggle).not.toBeChecked();
    const shown = async () => {
      await linkReady(dialog);
      return JSON.stringify(await decodeLink(linkOf(dialog)));
    };
    for (const secret of Object.values(PRIVATE)) {
      expect(await shown()).not.toContain(String(secret));
      expect(preview(dialog)).not.toHaveTextContent(String(secret));
    }

    await user.click(dialog.getByRole('switch', { name: 'Your notes' }));
    expect(await shown()).toContain(PRIVATE.note);
    expect(preview(dialog)).toHaveTextContent(PRIVATE.note);
    expect(await shown()).not.toContain(PRIVATE.stay);

    await user.click(dialog.getByRole('switch', { name: 'Booking details and where you stay' }));
    expect(await shown()).toContain(PRIVATE.stay);
    expect(preview(dialog)).toHaveTextContent(PRIVATE.reference);

    expect(preview(dialog)).not.toHaveTextContent('Budget');
    await user.click(dialog.getByRole('switch', { name: 'What you paid and your budget' }));
    expect(await shown()).toContain(String(PRIVATE.paid));
    expect(preview(dialog)).toHaveTextContent('Budget: €4,321');
    expect(preview(dialog)).toHaveTextContent('Paid €987.65');
  });

  it('copies the link, and says when a later choice has changed it', async () => {
    const { user, dialog } = await open();
    await user.click(dialog.getByRole('button', { name: 'Copy link' }));
    expect(await window.navigator.clipboard.readText()).toBe(linkOf(dialog));
    expect(dialog.queryByText(/has changed since you copied it/)).not.toBeInTheDocument();
    await user.click(dialog.getByRole('switch', { name: 'Your notes' }));
    expect(await dialog.findByText(/has changed since you copied it/)).toBeInTheDocument();
  });

  it('never offers the link of the choices before, not even for a moment', async () => {
    const { user, dialog } = await open();
    await user.click(dialog.getByRole('switch', { name: 'Your notes' }));
    await linkReady(dialog);
    const withNotes = linkOf(dialog);
    await window.navigator.clipboard.writeText('nothing of ours');
    const seen: string[] = [];
    const watcher = new MutationObserver(() => seen.push(linkOf(dialog)));
    watcher.observe(field(dialog), { attributes: true });
    fireEvent.click(dialog.getByRole('switch', { name: 'Your notes' }));
    expect(linkOf(dialog)).toBe('');
    fireEvent.click(dialog.getByRole('button', { name: 'Copy link' }));
    await linkReady(dialog);
    watcher.disconnect();
    expect(seen).not.toContain(withNotes);
    expect(await window.navigator.clipboard.readText()).toBe('nothing of ours');
    expect(await decodeLink(linkOf(dialog))).not.toHaveProperty('notes');
  });

  it('selects the link for the traveler when the browser will not copy', async () => {
    const { user, dialog } = await open();
    vi.spyOn(window.navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    await user.click(dialog.getByRole('button', { name: 'Copy link' }));
    const input = field(dialog);
    await waitFor(() => expect(input.selectionEnd).toBe(input.value.length));
    expect(input).toHaveFocus();
  });

  it('offers the share menu only where the device has one', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, 'share', { value: share, configurable: true });
    const { user, dialog } = await open();
    await user.click(dialog.getByRole('button', { name: 'Share…' }));
    expect(share).toHaveBeenCalledWith({ title: 'Two days in Florence', url: linkOf(dialog) });
    Reflect.deleteProperty(window.navigator, 'share');
  });

  it('says so and offers a file when the trip does not fit in a link', async () => {
    const { dialog } = await open(hugeTrip());
    expect(dialog.queryByRole('textbox', { name: 'Share link' })).not.toBeInTheDocument();
    expect(dialog.getByText('This trip does not fit in a link')).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Download a copy to send' })).toBeInTheDocument();
  });

  it('shows no short-link controls where there are no accounts', async () => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('demo'))));
    const { dialog } = await open();
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(dialog.queryByRole('heading', { name: 'Short link' })).not.toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
  });
});

describe('short links', () => {
  beforeEach(() => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('googleGlobal'))));
  });

  function fakeBackend() {
    const backend = {
      create: vi.fn<ShareBackend['create']>(async () => ({
        token: 'tok-1',
        url: 'https://app.example/shared/tok-1',
      })),
      revoke: vi.fn<ShareBackend['revoke']>(async () => {}),
      get: vi.fn<ShareBackend['get']>(async () => null),
    };
    unregister = registerShareBackend(backend);
    return backend;
  }

  it('asks a signed-out traveler to sign in, and makes nothing', async () => {
    const backend = fakeBackend();
    const { user, dialog } = await open();
    await user.click(await dialog.findByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('The sign-in dialog')).toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: 'Create short link' })).not.toBeInTheDocument();
    expect(backend.create).not.toHaveBeenCalled();
  });

  it('sends exactly the chosen copy, then copies, updates and turns it off', async () => {
    signIn();
    const backend = fakeBackend();
    const { user, dialog } = await open();
    await user.click(await dialog.findByRole('button', { name: 'Create short link' }));

    const sent = backend.create.mock.calls[0]?.[1];
    expect(backend.create.mock.calls[0]?.[0]).toBe(tripId);
    for (const secret of Object.values(PRIVATE)) expect(JSON.stringify(sent)).not.toContain(String(secret));

    expect(await dialog.findByRole('textbox', { name: 'Short link' })).toHaveValue(
      'https://app.example/shared/tok-1',
    );
    await user.click(dialog.getByRole('button', { name: 'Copy short link' }));
    expect(await window.navigator.clipboard.readText()).toBe('https://app.example/shared/tok-1');

    await user.click(dialog.getByRole('switch', { name: 'Your notes' }));
    expect(dialog.getByText(/made with other choices/)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Update link' }));
    expect(JSON.stringify(backend.create.mock.calls[1]?.[1])).toContain(PRIVATE.note);

    await user.click(dialog.getByRole('button', { name: 'Turn off link' }));
    const sure = await screen.findByRole('dialog', { name: 'Turn off this link?' });
    expect(backend.revoke).not.toHaveBeenCalled();
    await user.click(within(sure).getByRole('button', { name: 'Turn off link' }));
    expect(backend.revoke).toHaveBeenCalledWith(tripId);
    expect(await dialog.findByRole('button', { name: 'Create short link' })).toBeInTheDocument();
  });

  it('knows about a link made earlier, on this or another device', async () => {
    signIn();
    fakeBackend();
    const id = useTripsStore.getState().createTrip(privateTrip());
    useTripsStore.getState().setTripMeta(id, {
      cloud: { id: 'row-1', syncedAt: '2026-01-01T00:00:00.000Z', shareToken: 'tok-9' },
    });
    render(<ShareDialog tripId={id} open onOpenChange={() => {}} />, { wrapper: createQueryWrapper() });
    expect(await screen.findByRole('textbox', { name: 'Short link' })).toHaveValue(
      `${window.location.origin}/shared/tok-9`,
    );
  });

  it('shows why a link was not made, and lets the traveler try again', async () => {
    signIn();
    const backend = fakeBackend();
    backend.create.mockRejectedValueOnce(new Error('Could not reach the server.'));
    const { user, dialog } = await open();
    await user.click(await dialog.findByRole('button', { name: 'Create short link' }));
    const alert = await dialog.findByRole('alert');
    expect(alert).toHaveTextContent('Could not reach the server.');
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await dialog.findByRole('textbox', { name: 'Short link' })).toBeInTheDocument();
    expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says that an update failed, not that there is no link', async () => {
    signIn();
    const backend = fakeBackend();
    const { user, dialog } = await open();
    await user.click(await dialog.findByRole('button', { name: 'Create short link' }));
    await dialog.findByRole('textbox', { name: 'Short link' });
    backend.create.mockRejectedValueOnce(new Error('Could not reach the server.'));
    await user.click(dialog.getByRole('button', { name: 'Update link' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('The link still shows the trip as it was');
  });

  it('gives another app no title that names the stay', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, 'share', { value: share, configurable: true });
    signIn();
    fakeBackend();
    const { user, dialog } = await open(privateTrip({ title: `A week at ${PRIVATE.stay}` }));
    await user.click(await dialog.findByRole('button', { name: 'Create short link' }));
    await user.click(await dialog.findByRole('button', { name: 'Share short link…' }));
    expect(share).toHaveBeenCalledWith({
      title: 'A week at the accommodation',
      url: 'https://app.example/shared/tok-1',
    });
    Reflect.deleteProperty(window.navigator, 'share');
  });

  it('does not offer one for a trip that is itself only being looked at', async () => {
    signIn();
    fakeBackend();
    const id = useTripsStore.getState().openEphemeralTrip(sampleItinerary());
    render(<ShareDialog tripId={id} open onOpenChange={() => {}} />, { wrapper: createQueryWrapper() });
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(screen.queryByRole('heading', { name: 'Short link' })).not.toBeInTheDocument();
  });
});
