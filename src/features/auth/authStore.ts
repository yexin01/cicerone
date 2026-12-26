/**
 * Who is signed in, and the steps of signing in and out. Tokens stay inside the Supabase client:
 * nothing here stores or logs them.
 */

import type { Session as SupabaseSession, User } from '@supabase/supabase-js';
import { create } from 'zustand';
import { readCallback, redirectUrl, removeCallbackFromAddress } from './callback.ts';
import { loadSupabase } from './client.ts';
import type { SupabaseClient, SupabaseConfig } from './client.ts';
import { STALE_LINK_MESSAGE, authMessage } from './messages.ts';
import type { OAuthProvider } from './providers.ts';
import { syncState } from './runtime.ts';

export interface AuthUser {
  id: string;
  email?: string;
  name?: string;
  avatarUrl?: string;
}

export interface AuthState {
  status: 'loading' | 'signed-out' | 'signed-in';
  user: AuthUser | null;
  /** The sign-in library could not be loaded (offline). */
  unavailable: boolean;
  /** An email was sent; its link or code finishes signing in. */
  pending: { email: string; sentAt: number } | null;
  /** What went wrong on the way back from a link or a provider. */
  returnError: string | null;
  /** This page load finished a sign-in from a link or a provider. */
  returned: boolean;
  /** The app asks for the sign-in dialog, because the server refused a request. */
  prompt: boolean;
}

const initial: AuthState = {
  status: 'loading',
  user: null,
  unavailable: false,
  pending: null,
  returnError: null,
  returned: false,
  prompt: false,
};

export const useAuthStore = create<AuthState>()(() => initial);

/** Enough for a normal renewal. A request without the token is answered as a visitor's. */
const TOKEN_WAIT_MS = 4000;
/** Where the server turns visitors away, waiting is better than being refused. */
export const REQUIRED_TOKEN_WAIT_MS = 15_000;

let started: { key: string; client: Promise<SupabaseClient> } | null = null;
/** The question for the token that has not been answered yet. */
let asked: { at: number; token: Promise<string | null> } | null = null;

function userOf(user: User): AuthUser {
  const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
  const data: Record<string, unknown> = user.user_metadata ?? {};
  const name = text(data.full_name) ?? text(data.name);
  const avatarUrl = text(data.avatar_url);
  return {
    id: user.id,
    ...(user.email ? { email: user.email } : {}),
    ...(name ? { name } : {}),
    ...(avatarUrl ? { avatarUrl } : {}),
  };
}

function applySession(session: SupabaseSession | null): void {
  // Offline, a session can be missing for a while: only signing out makes deletions nobody's.
  if (session) syncState.setActive(session.user.id);
  useAuthStore.setState((s) => {
    if (!session) return s.status === 'signed-out' ? s : { status: 'signed-out', user: null };
    // A refreshed token is the same person: nothing needs to render again.
    if (s.status === 'signed-in' && s.user?.id === session.user.id) return s;
    return {
      status: 'signed-in',
      user: userOf(session.user),
      pending: null,
      returnError: null,
      prompt: false,
    };
  });
}

/** Loads the client and restores or completes a sign-in. Safe to call from several places. */
export function startAuth(config: SupabaseConfig): Promise<SupabaseClient> {
  const key = `${config.url}\n${config.anonKey}`;
  if (started?.key === key) return started.client;
  // Read before the client exists: it removes some of this from the address itself.
  const returned = readCallback(window.location.href);
  const client = (async () => {
    const supabase = await loadSupabase(config);
    // Must not call back into the client from here (it holds a lock while notifying).
    supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') syncState.setActive(null);
      applySession(session);
    });
    const { error } = await supabase.auth.initialize();
    removeCallbackFromAddress();
    const { data, error: unread } = await supabase.auth.getSession();
    if (!data.session && !unread) syncState.setActive(null);
    applySession(data.session);
    useAuthStore.setState({ unavailable: false });

    if (returned.error) {
      useAuthStore.setState({
        returnError: /expired|invalid/i.test(returned.error)
          ? STALE_LINK_MESSAGE
          : 'Sign-in was not completed. Try again.',
      });
    } else if (returned.code || returned.implicit) {
      if (data.session && !returned.implicit) useAuthStore.setState({ returned: true });
      else useAuthStore.setState({ returnError: error ? authMessage(error) : STALE_LINK_MESSAGE });
    }
    return supabase;
  })();
  started = { key, client };
  client.catch(() => {
    if (started?.client === client) started = null;
    useAuthStore.setState({ status: 'signed-out', user: null, unavailable: true });
  });
  return client;
}

/** The client of the running session; rejects before `startAuth`. */
function current(): Promise<SupabaseClient> {
  return started?.client ?? Promise.reject(new TypeError('Sign-in is not ready yet.'));
}

/**
 * For API requests: the session's token, or `null` when signed out. Loading the library or renewing
 * an expired session can take half a minute while the sign-in service does not answer; planning,
 * maps and weather must not stand still for that long, so it is given up after `waitMs`. Requests
 * made meanwhile wait for the same answer, and not all over again.
 */
export async function accessToken(waitMs = TOKEN_WAIT_MS): Promise<string | null> {
  if (!started) return null;
  asked ??= {
    at: Date.now(),
    token: started.client
      .then((client) => client.auth.getSession())
      .then(({ data }) => data.session?.access_token ?? null)
      .finally(() => (asked = null)),
  };
  const { at, token } = asked;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const givenUp = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), at + waitMs - Date.now());
  });
  return Promise.race([token, givenUp]).finally(() => clearTimeout(timer));
}

type Outcome = string | null;

/** Runs one auth call and returns what to tell the user if it failed. */
async function attempt(call: (client: SupabaseClient) => Promise<{ error: unknown }>): Promise<Outcome> {
  try {
    const { error } = await call(await current());
    return error ? authMessage(error) : null;
  } catch (error) {
    return authMessage(error);
  }
}

export async function sendSignInEmail(email: string): Promise<Outcome> {
  const outcome = await attempt((client) =>
    client.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: redirectUrl(), shouldCreateUser: true },
    }),
  );
  if (outcome === null) {
    useAuthStore.setState({ pending: { email, sentAt: Date.now() }, returnError: null });
  }
  return outcome;
}

export function verifyEmailCode(code: string): Promise<Outcome> {
  const email = useAuthStore.getState().pending?.email;
  if (!email) return Promise.resolve('Ask for a new code first.');
  return attempt((client) => client.auth.verifyOtp({ email, token: code, type: 'email' }));
}

/** For accounts made with the first version of the app, which all have a password. */
export const signInWithPassword = (email: string, password: string): Promise<Outcome> =>
  attempt((client) => client.auth.signInWithPassword({ email, password }));

/** Leaves the page for the provider; returns only if that could not start. */
export function signInWithProvider(provider: OAuthProvider['id']): Promise<Outcome> {
  return attempt((client) =>
    client.auth.signInWithOAuth({ provider, options: { redirectTo: redirectUrl() } }),
  );
}

export async function signOutHere(): Promise<Outcome> {
  // `local` ends this browser's session only, and works without a connection: the library forgets
  // the session first, so failing to tell the server about it is not a failure here.
  let outcome = await attempt((client) => client.auth.signOut({ scope: 'local' }));
  if (outcome && !(await accessToken().catch(() => null))) outcome = null;
  syncState.setActive(null);
  applySession(null);
  return outcome;
}

/** A renewal refused with one of these is refused for good; anything else may be different next time. */
const SESSION_OVER: ReadonlySet<unknown> = new Set([400, 401, 403, 404]);

/**
 * The server refused a request for want of a sign-in: is signing in the way on? A session that was
 * ended on another device looks fine here until it is renewed, up to an hour later, so that is tried now.
 */
export async function signInNeeded(): Promise<boolean> {
  const { status } = useAuthStore.getState();
  if (status !== 'signed-in') return status === 'signed-out';
  const { error } = await (await current()).auth.refreshSession();
  if (!SESSION_OVER.has(error?.status)) return false;
  await signOutHere();
  return true;
}

/** Ends every session of this account, then this one. */
export async function signOutEverywhere(): Promise<void> {
  const failed = await attempt((client) => client.auth.signOut({ scope: 'global' }));
  if (failed) {
    await signOutHere();
    return;
  }
  syncState.setActive(null);
  applySession(null);
}

export const forgetPendingEmail = () => useAuthStore.setState({ pending: null });
export const dismissReturnError = () => useAuthStore.setState({ returnError: null });
export const setSignInPrompt = (prompt: boolean) => useAuthStore.setState({ prompt });

/** For tests. */
export function resetAuth(): void {
  started = null;
  asked = null;
  useAuthStore.setState(initial, true);
}
