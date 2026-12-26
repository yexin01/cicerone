/** The sign-in half of the Supabase client, for tests. The data half is `FakeCloud`. */

import { vi } from 'vitest';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';

export const EMAIL_CODE = '123456';
export const PASSWORD = 'correct horse';

export const session = (id = 'user-a', email = 'ann@example.com'): Session => ({
  access_token: `token-of-${id}`,
  refresh_token: 'refresh',
  expires_in: 3600,
  token_type: 'bearer',
  user: {
    id,
    email,
    app_metadata: {},
    user_metadata: {},
    aud: 'authenticated',
    created_at: '2026-01-01T00:00:00Z',
  },
});

type Listener = (event: AuthChangeEvent, session: Session | null) => void;

export function createFakeSupabase() {
  let current: Session | null = null;
  const listeners = new Set<Listener>();
  const emit = (event: AuthChangeEvent, next: Session | null) => {
    current = next;
    for (const listener of listeners) listener(event, next);
  };
  const ok = () => Promise.resolve({ data: {}, error: null });

  const auth = {
    onAuthStateChange: vi.fn((listener: Listener) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    }),
    initialize: vi.fn((): Promise<{ error: unknown }> => Promise.resolve({ error: null })),
    getSession: vi.fn(() => Promise.resolve({ data: { session: current }, error: null })),
    refreshSession: vi.fn((): Promise<{ error: unknown }> => ok()),
    signInWithOtp: vi.fn((_options: unknown): Promise<{ error: unknown }> => ok()),
    verifyOtp: vi.fn(({ token }: { token: string }): Promise<{ error: unknown }> => {
      if (token !== EMAIL_CODE) return Promise.resolve({ error: { code: 'otp_expired', status: 403 } });
      emit('SIGNED_IN', session());
      return ok();
    }),
    signInWithPassword: vi.fn(({ password }: { password: string }): Promise<{ error: unknown }> => {
      if (password !== PASSWORD) {
        return Promise.resolve({ error: { code: 'invalid_credentials', status: 400 } });
      }
      emit('SIGNED_IN', session());
      return ok();
    }),
    signInWithOAuth: vi.fn((_options: unknown): Promise<{ error: unknown }> => ok()),
    signOut: vi.fn((_options: unknown): Promise<{ error: unknown }> => {
      emit('SIGNED_OUT', null);
      return ok();
    }),
  };

  return {
    auth,
    emit,
    /** A session from an earlier visit, or the one a link brings. */
    restore(next: Session | null) {
      current = next;
    },
  };
}
export type FakeSupabase = ReturnType<typeof createFakeSupabase>;
