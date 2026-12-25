/**
 * Optional Supabase authentication. Tokens are verified against the project's signing keys; when
 * Supabase is not configured both middlewares let every request through.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { isSupabaseConfigured } from './env.ts';
import { AppError, errorResponse } from './lib/errors.ts';
import type { Env } from './types.ts';

export interface AuthEnv {
  Variables: { userId: string; accessToken: string };
}

export function createAuth(env: Env, opts: { fetchImpl?: typeof fetch } = {}) {
  const configured = isSupabaseConfigured(env);
  // one client per instance: it caches the project's JWKS
  let verifier: SupabaseClient | undefined;

  const identify = async (c: Context<AuthEnv>): Promise<boolean> => {
    if (c.get('userId')) return true;
    const token = /^Bearer (\S+)$/i.exec(c.req.header('Authorization') ?? '')?.[1];
    if (!token || !env.supabaseUrl || !env.supabaseAnonKey) return false;
    try {
      verifier ??= createClient(env.supabaseUrl, env.supabaseAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: opts.fetchImpl ? { fetch: opts.fetchImpl } : {},
      });
      // asymmetric keys are verified locally; legacy HS256 tokens cost a call to the auth server
      const { data, error } = await verifier.auth.getClaims(token);
      if (error || !data || data.claims.role !== 'authenticated') return false;
      c.set('userId', data.claims.sub);
      c.set('accessToken', token);
      return true;
    } catch {
      return false;
    }
  };

  return {
    /** Sets `userId` for a valid bearer token; never rejects. */
    optionalUser: createMiddleware<AuthEnv>(async (c, next) => {
      if (configured) await identify(c);
      await next();
    }),
    /** Answers 401 unless the request carries a valid bearer token. */
    requireUser: createMiddleware<AuthEnv>(async (c, next) => {
      if (configured && !(await identify(c))) {
        return errorResponse(c, new AppError('unauthorized', 'Please sign in to continue.'));
      }
      await next();
    }),
  };
}
