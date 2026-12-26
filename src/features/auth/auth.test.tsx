/**
 * The account menu, the sign-in dialog and the background part together, with the Supabase library
 * replaced at its module boundary.
 */

import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { API_PATHS } from '../../../shared/api.ts';
import { Toaster } from '../../components/ui/Toaster.tsx';
import { ConfirmHost } from '../../components/ui/ConfirmHost.tsx';
import { apiFetch } from '../../lib/api/client.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  createQueryWrapper,
  publicConfig,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import { accessToken, resetAuth, useAuthStore } from './authStore.ts';
import { resetSupabase } from './client.ts';
import { AccountMenu, CloudSync } from './index.ts';
import { setSyncController, syncState, useCloudStore } from './runtime.ts';
import { shortLinks } from './shortLinks.ts';
import { RemoteError } from './sync/remote.ts';
import { FakeCloud } from './testing/fakeCloud.ts';
import { EMAIL_CODE, PASSWORD, createFakeSupabase, session } from './testing/fakeSupabase.ts';
import type { FakeSupabase } from './testing/fakeSupabase.ts';

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  remoteFor: vi.fn(),
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: mocks.createClient }));
vi.mock('./sync/supabaseRemote.ts', () => ({
  createSupabaseRemote: (_client: unknown, userId: string) => mocks.remoteFor(userId) as unknown,
  remoteError: vi.fn(),
}));

const restart = vi.hoisted(() => vi.fn());
vi.mock('./restart.ts', () => ({ restart }));

const server = setupMswServer();
const SETTINGS = 'https://project.example/auth/v1/settings';

let supabase: FakeSupabase;
let cloud: FakeCloud;

beforeEach(() => {
  resetDataLayer();
  resetAuth();
  resetSupabase();
  setSyncController(null);
  window.history.replaceState(null, '', '/');
  supabase = createFakeSupabase();
  cloud = new FakeCloud();
  mocks.createClient.mockReset().mockImplementation(() => supabase);
  restart.mockReset();
  mocks.remoteFor.mockReset().mockImplementation((userId: string) => cloud.forUser(userId));
  server.use(
    http.get(SETTINGS, () => HttpResponse.json({ external: { google: true, email: true, github: false } })),
  );
});

const withAccounts = (features: { authRequired?: boolean } = {}) => {
  const config = publicConfig('googleGlobal');
  server.use(
    http.get(url(API_PATHS.config), () =>
      HttpResponse.json({ ...config, features: { ...config.features, supabase: true, ...features } }),
    ),
  );
};

function renderApp() {
  const user = userEvent.setup();
  render(
    <>
      <AccountMenu />
      <CloudSync />
      <Toaster />
      <ConfirmHost />
    </>,
    { wrapper: createQueryWrapper() },
  );
  return user;
}

type User = ReturnType<typeof userEvent.setup>;

async function openMenu(user: User) {
  await user.click(await screen.findByRole('button', { name: /^Account/ }));
  return screen.findByRole('dialog', { name: 'Account' });
}

async function openSignIn(user: User) {
  const menu = await openMenu(user);
  await user.click(await within(menu).findByRole('button', { name: 'Sign in' }));
  return screen.findByRole('dialog', { name: 'Sign in to Cicerone' });
}

/** A call like the ones the app makes; the answer does not matter here. */
const call = (path: string, body?: unknown) =>
  apiFetch(path, { schema: z.unknown(), ...(body === undefined ? {} : { body }) });

const signedIn = () => waitFor(() => expect(useAuthStore.getState().status).toBe('signed-in'));
const addTrip = () => act(() => void useTripsStore.getState().createTrip(sampleItinerary()));

describe('without accounts', () => {
  it('says where trips are kept and never loads the library', async () => {
    const user = renderApp();
    const menu = await openMenu(user);
    expect(within(menu).getByText('Trips are saved in this browser')).toBeInTheDocument();
    expect(within(menu).getByRole('link', { name: 'Your travel profile' })).toBeInTheDocument();
    expect(within(menu).queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
    expect(mocks.createClient).not.toHaveBeenCalled();
  });
});

describe('signing in', () => {
  it('uses the one-time code flow and only the providers that are turned on', async () => {
    withAccounts();
    const user = renderApp();
    const dialog = await openSignIn(user);

    expect(await within(dialog).findByRole('button', { name: 'Continue with Google' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /GitHub|Apple/ })).not.toBeInTheDocument();
    expect(mocks.createClient).toHaveBeenCalledWith(
      'https://project.example',
      'anon-key',
      expect.objectContaining({ auth: expect.objectContaining({ flowType: 'pkce' }) as unknown }),
    );

    await user.click(within(dialog).getByRole('button', { name: 'Email me a sign-in link' }));
    expect(within(dialog).getByRole('textbox', { name: 'Email address' })).toBeInvalid();
    expect(supabase.auth.signInWithOtp).not.toHaveBeenCalled();

    await user.type(within(dialog).getByRole('textbox', { name: 'Email address' }), 'ann@example.com');
    await user.click(within(dialog).getByRole('button', { name: 'Email me a sign-in link' }));
    expect(supabase.auth.signInWithOtp).toHaveBeenCalledWith({
      email: 'ann@example.com',
      options: { emailRedirectTo: `${window.location.origin}/`, shouldCreateUser: true },
    });

    const code = await screen.findByRole('textbox', { name: 'Code from the email' });
    expect(screen.getByRole('button', { name: /Send again in \d+s/ })).toBeDisabled();
    await user.type(code, '000000');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(/wrong or has expired/)).toBeInTheDocument();

    await user.clear(code);
    await user.type(code, EMAIL_CODE);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await signedIn();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Signed in')).toBeInTheDocument();
    expect(await screen.findByText('Your trips are synced.')).toBeInTheDocument();
    expect(supabase.auth.verifyOtp).toHaveBeenLastCalledWith({
      email: 'ann@example.com',
      token: EMAIL_CODE,
      type: 'email',
    });
  });

  it('takes the password of an account made with the first version', async () => {
    withAccounts();
    const user = renderApp();
    const dialog = await openSignIn(user);
    await user.type(within(dialog).getByRole('textbox', { name: 'Email address' }), 'ann@example.com');
    await user.click(within(dialog).getByRole('button', { name: 'Use a password instead' }));
    const password = within(dialog).getByLabelText('Password');
    expect(password).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
    expect(password).toBeInvalid();
    expect(supabase.auth.signInWithPassword).not.toHaveBeenCalled();

    await user.type(password, 'wrong{Enter}');
    expect(await within(dialog).findByText(/do not match/)).toBeInTheDocument();
    await user.clear(password);
    await user.type(password, `${PASSWORD}{Enter}`);
    await signedIn();
    expect(supabase.auth.signInWithPassword).toHaveBeenLastCalledWith({
      email: 'ann@example.com',
      password: PASSWORD,
    });
    expect(supabase.auth.signInWithOtp).not.toHaveBeenCalled();
  });

  it('hands over to a provider and comes back to the same page', async () => {
    withAccounts();
    window.history.replaceState(null, '', '/trips?sort=date');
    const user = renderApp();
    const dialog = await openSignIn(user);
    await user.click(await within(dialog).findByRole('button', { name: 'Continue with Google' }));
    expect(supabase.auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}/trips?sort=date` },
    });
  });

  it('does not claim that trips are synced on a server that cannot store them yet', async () => {
    withAccounts();
    cloud.outdated = true;
    renderApp();
    await waitFor(() => expect(useAuthStore.getState().status).toBe('signed-out'));
    act(() => supabase.emit('SIGNED_IN', session()));
    expect(await screen.findByText('Signed in')).toBeInTheDocument();
    expect(await screen.findByText(/only saved in this browser until this server/)).toBeInTheDocument();
    expect(screen.queryByText(/are synced/)).not.toBeInTheDocument();
  });

  it('says why an email could not be sent', async () => {
    withAccounts();
    supabase.auth.signInWithOtp.mockResolvedValue({
      error: { code: 'over_email_send_rate_limit', status: 429 },
    });
    const user = renderApp();
    const dialog = await openSignIn(user);
    await user.type(within(dialog).getByRole('textbox', { name: 'Email address' }), 'ann@example.com');
    await user.click(within(dialog).getByRole('button', { name: 'Email me a sign-in link' }));
    expect(await within(dialog).findByText(/Too many emails/)).toBeInTheDocument();
  });
});

describe('coming back from a link or a provider', () => {
  it('finishes on any page and takes the code out of the address', async () => {
    withAccounts();
    window.history.replaceState(null, '', '/trips?sort=date&code=one-time&sb_flow_id=x#top');
    supabase.auth.initialize.mockImplementation(() => {
      supabase.restore(session());
      return Promise.resolve({ error: null });
    });
    renderApp();
    await signedIn();
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      '/trips?sort=date#top',
    );
    expect(await screen.findByText('Signed in')).toBeInTheDocument();
  });

  it('explains a link that no longer works and leaves no trace of it', async () => {
    withAccounts();
    window.history.replaceState(
      null,
      '',
      '/?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired#error=access_denied&error_code=otp_expired',
    );
    renderApp();
    expect(await screen.findByText(/link has expired/)).toBeInTheDocument();
    expect(window.location.href).toBe(`${window.location.origin}/`);
  });

  it('leaves a trip shared inside the address alone', async () => {
    withAccounts();
    window.history.replaceState(null, '', '/s#v1.compressed-trip');
    renderApp();
    await waitFor(() => expect(useAuthStore.getState().status).toBe('signed-out'));
    expect(window.location.hash).toBe('#v1.compressed-trip');
  });
});

describe('signed in', () => {
  beforeEach(() => {
    withAccounts();
    supabase.restore(session());
  });

  it('syncs the trips of this browser and says so, without announcing an old session', async () => {
    addTrip();
    const user = renderApp();
    await waitFor(() => expect(cloud.live('user-a')).toHaveLength(1));
    const menu = await openMenu(user);
    expect(within(menu).getByText('ann@example.com')).toBeInTheDocument();
    expect(await within(menu).findByText('All changes saved')).toBeInTheDocument();
    expect(screen.queryByText('Signed in')).not.toBeInTheDocument();
  });

  it('sends the session with API calls', async () => {
    let header: string | null = null;
    server.use(
      http.get(url(API_PATHS.health), ({ request }) => {
        header = request.headers.get('authorization');
        return HttpResponse.json({ ok: true });
      }),
    );
    renderApp();
    await signedIn();
    await call(API_PATHS.health);
    expect(header).toBe('Bearer token-of-user-a');
  });

  it('does not hold up other requests while the sign-in service is not answering', async () => {
    renderApp();
    await signedIn();
    supabase.auth.getSession.mockReturnValue(new Promise(() => {}));
    await expect(accessToken(50)).resolves.toBeNull();
    // Later requests do not start waiting from the beginning.
    const start = performance.now();
    for (let i = 0; i < 10; i++) await expect(accessToken(50)).resolves.toBeNull();
    expect(performance.now() - start).toBeLessThan(300);
  });

  it('signs out of this browser only and keeps the trips', async () => {
    addTrip();
    const user = renderApp();
    await waitFor(() => expect(cloud.live('user-a')).toHaveLength(1));
    const menu = await openMenu(user);
    await user.click(within(menu).getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('Your trips stay in this browser.')).toBeInTheDocument();
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(useAuthStore.getState().status).toBe('signed-out');
    expect(Object.keys(useTripsStore.getState().trips)).toHaveLength(1);
    expect(useCloudStore.getState().state).toBe('off');
    expect(localStorage.getItem('cicerone.sync.v1')).toContain('"active":null');
  });

  it('says so when a trip deleted while signed out is back, and offers to delete it for good', async () => {
    addTrip();
    const user = renderApp();
    await waitFor(() => expect(cloud.live('user-a')).toHaveLength(1));
    act(() => supabase.emit('SIGNED_OUT', null));
    const id = useTripsStore.getState().order[0]!;
    act(() => void useTripsStore.getState().deleteTrip(id));

    act(() => supabase.emit('SIGNED_IN', session()));
    expect(await screen.findByText('“Two days in Florence” is back')).toBeInTheDocument();
    expect(useTripsStore.getState().order).toEqual([id]);
    expect(screen.queryByText(/Added a trip/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Delete it' }));
    expect(useTripsStore.getState().order).toEqual([]);
    expect(localStorage.getItem('cicerone.sync.v1')).toContain(`"deletes":{"${id}"`);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(useTripsStore.getState().order).toEqual([id]);
  });

  it('signs out without a connection, though the server could not be told', async () => {
    supabase.auth.signOut.mockImplementation(() => {
      supabase.emit('SIGNED_OUT', null);
      return Promise.resolve({ data: {}, error: { name: 'AuthRetryableFetchError', status: 0 } });
    });
    const user = renderApp();
    await signedIn();
    const menu = await openMenu(user);
    await user.click(within(menu).getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('Your trips stay in this browser.')).toBeInTheDocument();
    expect(screen.queryByText('Could not sign out')).not.toBeInTheDocument();
  });

  it('warns before signing out with changes that could not be sent', async () => {
    const user = renderApp();
    await signedIn();
    await waitFor(() => expect(useCloudStore.getState().state).toBe('synced'));
    cloud.offline = true;
    addTrip();
    const menu = await openMenu(user);
    await user.click(within(menu).getByRole('button', { name: 'Sign out' }));
    const question = await screen.findByRole('dialog', { name: 'Sign out with unsent changes?' });
    await user.click(within(question).getByRole('button', { name: 'Stay signed in' }));
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
    expect(useAuthStore.getState().status).toBe('signed-in');
  });

  it('can leave nothing behind on a computer that others use', async () => {
    addTrip();
    act(() => void useProfileStore.getState().updateProfile({ homeCity: 'Turin' }));
    const personal = {
      'cicerone.planner.v1': '{"notes":"Turin secret"}',
      'cicerone.landing.v1': 'Turin secret',
      'cicerone.import.v1': '{"version":1,"items":["Turin secret"]}',
      cicerone_saved_plans: '[{"destination":"Turin"}]',
    };
    for (const [key, value] of Object.entries(personal)) localStorage.setItem(key, value);
    const user = renderApp();
    await waitFor(() => expect(cloud.profiles.has('user-a')).toBe(true));
    const menu = await openMenu(user);
    await user.click(within(menu).getByRole('button', { name: 'Sign out and clear this browser…' }));
    const question = await screen.findByRole('dialog', { name: 'Sign out and clear this browser?' });
    expect(within(question).queryByText(/lost|for good/)).not.toBeInTheDocument();
    await user.click(within(question).getByRole('button', { name: 'Sign out and clear' }));
    await waitFor(() => expect(restart).toHaveBeenCalled());

    expect(useAuthStore.getState().status).toBe('signed-out');
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/Turin|Florence|user-a/);
    // The account has everything, and everything is back at the next sign-in, as if nothing was deleted.
    expect(cloud.live('user-a')).toHaveLength(1);
    act(() => supabase.emit('SIGNED_IN', session()));
    expect(await screen.findByText('Added a trip from your account')).toBeInTheDocument();
    await waitFor(() => expect(useProfileStore.getState().profile.homeCity).toBe('Turin'));
    expect(cloud.profiles.get('user-a')?.data).toMatchObject({ homeCity: 'Turin' });
  });

  it('says what clearing the browser would lose, and leaves another account’s trips', async () => {
    const theirs = useTripsStore.getState().createTrip(sampleItinerary({ id: 'trip-theirs' }));
    syncState.update((s) => void (s.owners[theirs] = 'user-b'));
    const user = renderApp();
    await signedIn();
    await waitFor(() => expect(useCloudStore.getState().state).toBe('synced'));
    cloud.offline = true;
    addTrip();
    const menu = await openMenu(user);
    await user.click(within(menu).getByRole('button', { name: 'Sign out and clear this browser…' }));
    const question = await screen.findByRole('dialog', { name: 'Sign out and clear this browser?' });
    expect(question).toHaveTextContent('1 change has not reached your account yet and will be lost.');
    await user.click(within(question).getByRole('button', { name: 'Cancel' }));
    expect(useAuthStore.getState().status).toBe('signed-in');
    expect(useTripsStore.getState().order).toHaveLength(2);

    await user.click(within(await openMenu(user)).getByRole('button', { name: /clear this browser…$/ }));
    await user.click(await screen.findByRole('button', { name: 'Sign out and clear' }));
    await waitFor(() => expect(restart).toHaveBeenCalled());
    expect(useTripsStore.getState().order).toEqual([theirs]);
  });

  it('shows what is wrong with sync and offers to try again', async () => {
    cloud.failures.set('listTrips', new RemoteError('setup', 'Cloud storage is not set up here.'));
    const user = renderApp();
    await waitFor(() => expect(useCloudStore.getState().state).toBe('error'));
    expect(screen.getByRole('button', { name: 'Account (sync needs attention)' })).toBeInTheDocument();
    const menu = await openMenu(user);
    expect(within(menu).getByText(/not set up here/)).toBeInTheDocument();
    cloud.failures.clear();
    await user.click(within(menu).getByRole('button', { name: 'Try again' }));
    expect(await within(menu).findByText('All changes saved')).toBeInTheDocument();
  });

  it('says why trips are only in this browser, and what helps', async () => {
    cloud.room = 0;
    addTrip();
    const user = renderApp();
    const menu = await openMenu(user);
    expect(
      await within(menu).findByText(/Your account is full\. 1 trip is only in this browser\. Delete trips/),
    ).toBeInTheDocument();

    cloud.room = Infinity;
    cloud.refused.add('trip-florence');
    await user.click(within(menu).getByRole('button', { name: 'Sync now' }));
    expect(
      await within(menu).findByText('The server did not accept 1 trip. It stays in this browser.'),
    ).toBeInTheDocument();

    cloud.refused.clear();
    await user.click(within(menu).getByRole('button', { name: 'Sync now' }));
    await waitFor(() => expect(cloud.live('user-a')).toHaveLength(1));
    expect(await within(menu).findByText('All changes saved')).toBeInTheDocument();
    expect(within(menu).queryByText(/in this browser\./)).not.toBeInTheDocument();
  });

  it('deletes the cloud data only after the word is typed, keeping the trips here', async () => {
    addTrip();
    const user = renderApp();
    await waitFor(() => expect(cloud.live('user-a')).toHaveLength(1));
    const menu = await openMenu(user);
    await user.click(within(menu).getByRole('button', { name: 'Delete cloud data…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete cloud data?' });
    const confirmButton = within(dialog).getByRole('button', { name: 'Delete cloud data' });
    expect(confirmButton).toBeDisabled();
    await user.type(within(dialog).getByRole('textbox'), 'delet{Enter}');
    expect(cloud.live('user-a')).toHaveLength(1);

    await user.type(within(dialog).getByRole('textbox'), 'e');
    await user.click(confirmButton);
    expect(await screen.findByText('Cloud data deleted')).toBeInTheDocument();
    expect(cloud.live('user-a')).toHaveLength(0);
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'global' });
    expect(Object.keys(useTripsStore.getState().trips)).toHaveLength(1);
  });

  it('keeps everything when the cloud could not be cleared', async () => {
    addTrip();
    const user = renderApp();
    await waitFor(() => expect(cloud.live('user-a')).toHaveLength(1));
    cloud.failures.set('purge', new RemoteError('server', 'The server is busy.'));
    const menu = await openMenu(user);
    await user.click(within(menu).getByRole('button', { name: 'Delete cloud data…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete cloud data?' });
    await user.type(within(dialog).getByRole('textbox'), 'delete{Enter}');
    expect(await within(dialog).findByText(/Deleting did not finish/)).toBeInTheDocument();
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
  });
});

describe('when the server requires a sign-in', () => {
  const refused = () =>
    HttpResponse.json({ error: { code: 'unauthorized', message: 'Sign in.' } }, { status: 401 });

  it('offers it after a request the traveler made, with the reason', async () => {
    withAccounts({ authRequired: true });
    server.use(http.post(url(API_PATHS.tripsParse), refused));
    renderApp();
    await waitFor(() => expect(useAuthStore.getState().status).toBe('signed-out'));
    await act(() => call(API_PATHS.tripsParse, {}).catch(() => {}));
    const dialog = await screen.findByRole('dialog', { name: 'Sign in to Cicerone' });
    expect(dialog).toHaveTextContent(/asks you to sign in before it plans/);
  });

  it('offers it again when the session was ended on another device', async () => {
    withAccounts({ authRequired: true });
    supabase.restore(session());
    supabase.auth.refreshSession.mockResolvedValue({
      error: { status: 400, code: 'refresh_token_not_found' },
    });
    server.use(http.post(url(API_PATHS.tripsParse), refused));
    renderApp();
    await waitFor(() => expect(useAuthStore.getState().status).toBe('signed-in'));
    await act(() => call(API_PATHS.tripsParse, {}).catch(() => {}));
    expect(await screen.findByRole('dialog', { name: 'Sign in to Cicerone' })).toBeInTheDocument();
    expect(syncState.read().active).toBeNull();
  });

  it.each([
    ['the session could be renewed', null],
    ['the sign-in service is down', { status: 503, name: 'AuthRetryableFetchError' }],
    ['the sign-in service is busy', { status: 429, code: 'over_request_rate_limit' }],
    ['another tab renewed it meanwhile', { status: 409, name: 'AuthRefreshDiscardedError' }],
  ])('keeps the traveler signed in when %s', async (_, error) => {
    withAccounts({ authRequired: true });
    supabase.restore(session());
    supabase.auth.refreshSession.mockResolvedValue({ error });
    server.use(http.post(url(API_PATHS.tripsParse), refused));
    renderApp();
    await waitFor(() => expect(useAuthStore.getState().status).toBe('signed-in'));
    await act(() => call(API_PATHS.tripsParse, {}).catch(() => {}));
    await waitFor(() => expect(supabase.auth.refreshSession).toHaveBeenCalledOnce());
    expect(useAuthStore.getState()).toMatchObject({ status: 'signed-in', prompt: false });
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
  });

  it('stays quiet for background requests', async () => {
    withAccounts({ authRequired: true });
    server.use(http.get(url(API_PATHS.health), refused));
    renderApp();
    await waitFor(() => expect(useAuthStore.getState().status).toBe('signed-out'));
    await act(() => call(API_PATHS.health).catch(() => {}));
    expect(useAuthStore.getState().prompt).toBe(false);
  });
});

describe('short links', () => {
  it('open for a visitor, and only an account can make one', async () => {
    const trip = sampleItinerary();
    const rpc = vi.fn(() => Promise.resolve({ data: trip, error: null, status: 200 }));
    Object.assign(supabase, { rpc });
    const links = shortLinks({ url: 'https://project.example', anonKey: 'publishable' });
    const token = '11111111-2222-4333-8444-555555555555';
    await expect(links.get(token)).resolves.toMatchObject({ title: trip.title });
    expect(rpc).toHaveBeenCalledWith('get_shared_travel', { p_token: token });
    await expect(links.create(trip.id, trip)).rejects.toThrow('Sign in');
  });
});
