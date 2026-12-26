/**
 * Optional Supabase authentication. Tokens are verified against the project's signing keys; when
 * Supabase is not configured both middlewares let every request through.
 */
import { createHash } from 'node:crypto';
import { createClient, isAuthRetryableFetchError, type SupabaseClient } from '@supabase/supabase-js';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { isSupabaseConfigured } from './env.ts';
import { AppError, errorResponse } from './lib/errors.ts';
import { clientKey, slidingWindow } from './lib/rateLimit.ts';
import type { AuthEnv, Env } from './types.ts';

/*
 * Checking a token can mean a request to the auth server (every legacy HS256 token, and any unknown
 * key id), and it happens before the request limits, which need to know the user. So an accepted token
 * is remembered for a little while, and a client that keeps sending ones that fail is not listened to
 * beyond this many a minute.
 */
const UNPROVEN_PER_MINUTE = 60;
const REMEMBER_MS = 30_000;
const REMEMBERED_MAX = 1000;
/** Every request with a token waits for the check, so an auth server that hangs must not hold them all. */
const CHECK_TIMEOUT_MS = 5_000;

const signInNeeded = () => new AppError('unauthorized', 'Please sign in to continue.');
/** Not the traveler's fault: signing in again would not help, waiting does. */
const uncheckable = (cause?: unknown) =>
  new AppError(
    'provider_unavailable',
    'Your sign-in could not be checked just now. Please try again shortly.',
    {
      retryable: true,
      cause,
    },
  );

export function createAuth(env: Env, opts: { fetchImpl?: typeof fetch; now?: () => number } = {}) {
  const now = opts.now ?? Date.now;
  const unproven = slidingWindow({ limit: UNPROVEN_PER_MINUTE, now });
  /** Accepted tokens by hash, oldest first. */
  const accepted = new Map<string, { userId: string; until: number }>();
  const configured = isSupabaseConfigured(env);
  // one client per instance: it caches the project's JWKS
  let verifier: SupabaseClient | undefined;
  const doFetch: typeof fetch = (input, init) =>
    (opts.fetchImpl ?? fetch)(input, { ...init, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });

  /** Notes who is asking; for everyone else, says why the request has no user. */
  const identify = async (c: Context<AuthEnv>): Promise<AppError | undefined> => {
    if (c.get('userId')) return undefined;
    const token = /^Bearer (\S+)$/i.exec(c.req.header('Authorization') ?? '')?.[1];
    if (!token || !env.supabaseUrl || !env.supabaseAnonKey) return signInNeeded();
    const signedIn = (userId: string) => {
      c.set('userId', userId);
      c.set('accessToken', token);
      return undefined;
    };
    const hash = createHash('sha256').update(token).digest('base64url');
    const known = accepted.get(hash);
    if (known && known.until > now()) return signedIn(known.userId);
    // taken before asking, so that a burst cannot outrun its own failures; given back on success
    const attempt = unproven(clientKey(c));
    if (attempt.refused) return uncheckable();
    try {
      verifier ??= createClient(env.supabaseUrl, env.supabaseAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: { fetch: doFetch },
      });
      // asymmetric keys are verified locally; legacy HS256 tokens cost a call to the auth server
      const { data, error } = await verifier.auth.getClaims(token);
      if (isAuthRetryableFetchError(error)) return uncheckable(error);
      if (error || !data || data.claims.role !== 'authenticated') return signInNeeded();
      attempt.refund();
      accepted.delete(hash);
      accepted.set(hash, {
        userId: data.claims.sub,
        until: Math.min(now() + REMEMBER_MS, data.claims.exp * 1000),
      });
      if (accepted.size > REMEMBERED_MAX) accepted.delete(accepted.keys().next().value as string);
      return signedIn(data.claims.sub);
    } catch {
      // not a readable token at all
      return signInNeeded();
    }
  };

  return {
    /** Sets `userId` for a valid bearer token; never rejects. */
    optionalUser: createMiddleware<AuthEnv>(async (c, next) => {
      if (configured) await identify(c);
      await next();
    }),
    /** Answers 401 unless the request carries a valid bearer token, or 503 when nobody can tell. */
    requireUser: createMiddleware<AuthEnv>(async (c, next) => {
      const refusal = configured ? await identify(c) : undefined;
      if (refusal) return errorResponse(c, refusal);
      await next();
    }),
  };
}
