/**
 * Sign-in: another account (Google and whatever else is turned on) or an email link with a code.
 * Accounts of the app's first version have a password, which still works; new ones get none.
 * Accounts are optional, so every other state (not set up, offline) says what still works.
 */

import { MailCheck } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent } from 'react';
import { Button, Callout, Dialog, Field, Input, LoadingBlock, Separator } from '../../components/ui/index.ts';
import { useCapabilities } from '../../lib/config.ts';
import {
  forgetPendingEmail,
  sendSignInEmail,
  signInWithPassword,
  signInWithProvider,
  startAuth,
  useAuthStore,
  verifyEmailCode,
} from './authStore.ts';
import type { SupabaseConfig } from './client.ts';
import { useOAuthProviders } from './providers.ts';
import type { OAuthProvider } from './providers.ts';
import { useSupabaseConfig } from './useSession.ts';

const RESEND_AFTER_MS = 60_000;

const onConnectionChange = (listener: () => void) => {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
};
const useOnline = () => useSyncExternalStore(onConnectionChange, () => navigator.onLine);

export function SignInDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { status: configStatus, cloud, authRequired } = useCapabilities();
  const config = useSupabaseConfig();
  const status = useAuthStore((s) => s.status);
  const unavailable = useAuthStore((s) => s.unavailable);
  const pending = useAuthStore((s) => s.pending);
  const user = useAuthStore((s) => s.user);
  const online = useOnline();

  const signedIn = cloud && status === 'signed-in';
  const close = useEffectEvent(() => onOpenChange(false));
  // Signing in (here, from the link, or in another tab) finishes what the dialog was for.
  const before = useRef(status);
  useEffect(() => {
    const was = before.current;
    before.current = status;
    if (open && was !== 'signed-in' && status === 'signed-in') close();
  }, [open, status]);

  // The library could not be fetched earlier: opening the dialog tries again.
  useEffect(() => {
    if (open && config && unavailable) startAuth(config).catch(() => {});
  }, [open, config, unavailable]);

  let title = 'Sign in to Cicerone';
  let body;
  if (configStatus === 'loading' || (cloud && status === 'loading' && !unavailable)) {
    body = <LoadingBlock label="Checking sign-in" />;
  } else if (configStatus === 'ready' && !cloud) {
    title = 'Accounts are not set up';
    body = (
      <p className="text-sm text-muted-foreground">
        This server has no accounts. Your trips are saved in this browser and nothing is synced.
      </p>
    );
  } else if (signedIn) {
    title = 'You are signed in';
    body = <p className="text-sm break-words text-muted-foreground">As {user?.email ?? 'you'}.</p>;
  } else if (!online || unavailable || !config) {
    body = (
      <Callout tone="warning" title={online ? 'Sign-in cannot be reached' : 'You are offline'}>
        {online ? 'Check your connection, then close this and try again.' : 'Sign in once you are connected.'}{' '}
        Your trips stay in this browser meanwhile.
      </Callout>
    );
  } else if (pending) {
    title = 'Check your email';
    body = <CodeStep email={pending.email} sentAt={pending.sentAt} />;
  } else {
    body = <StartStep config={config} />;
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      size="sm"
      {...(cloud && !signedIn && status !== 'loading'
        ? {
            description: authRequired
              ? 'This server asks you to sign in before it plans, chats or imports. Nothing you typed is lost.'
              : 'Optional. Your trips and travel profile then follow you to your other devices.',
          }
        : {})}
    >
      {body}
    </Dialog>
  );
}

function StartStep({ config }: { config: SupabaseConfig }) {
  const providers = useOAuthProviders(config);
  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState<string | null>(null);
  /** `null` while signing in with an email link. */
  const [password, setPassword] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [leaving, setLeaving] = useState<OAuthProvider['id'] | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const address = email.trim();
    setPasswordError(null);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setEmailError('Enter your email address, such as name@example.com.');
      input.current?.focus();
      return;
    }
    setEmailError(null);
    if (password === '') {
      setPasswordError('Enter your password.');
      passwordInput.current?.focus();
      return;
    }
    setSending(true);
    const outcome = await (password === null
      ? sendSignInEmail(address)
      : signInWithPassword(address, password));
    setSending(false);
    if (password === null) setEmailError(outcome);
    else {
      setPasswordError(outcome);
      if (outcome) passwordInput.current?.focus();
    }
  };

  const continueWith = async (provider: OAuthProvider['id']) => {
    setProviderError(null);
    setLeaving(provider);
    const outcome = await signInWithProvider(provider);
    // Success leaves the page; only a failure comes back here.
    if (outcome) {
      setProviderError(outcome);
      setLeaving(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {providers.length > 0 ? (
        <>
          <div className="flex flex-col gap-2">
            {providers.map((provider) => (
              <Button
                key={provider.id}
                variant="outline"
                size="lg"
                fullWidth
                loading={leaving === provider.id}
                leadingIcon={provider.id === 'google' ? <GoogleMark /> : undefined}
                onClick={() => void continueWith(provider.id)}
              >
                {provider.label}
              </Button>
            ))}
          </div>
          {providerError ? (
            <Callout tone="danger" live>
              {providerError}
            </Callout>
          ) : null}
          <div className="flex items-center gap-3 text-caption text-muted-foreground">
            <Separator className="flex-1" />
            or
            <Separator className="flex-1" />
          </div>
        </>
      ) : null}
      <form className="flex flex-col gap-3" onSubmit={(e) => void submit(e)} noValidate>
        <Field label="Email address" error={emailError}>
          <Input
            ref={input}
            type="email"
            name="email"
            autoComplete={password === null ? 'email' : 'username'}
            inputMode="email"
            spellCheck={false}
            data-autofocus
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setEmailError(null);
            }}
          />
        </Field>
        {password === null ? null : (
          <Field label="Password" error={passwordError}>
            <Input
              ref={passwordInput}
              type="password"
              name="password"
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setPasswordError(null);
              }}
            />
          </Field>
        )}
        <Button type="submit" size="lg" fullWidth loading={sending}>
          {password === null ? 'Email me a sign-in link' : 'Sign in'}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="self-center"
          onClick={() => {
            setPassword(password === null ? '' : null);
            setPasswordError(null);
          }}
        >
          {password === null ? 'Use a password instead' : 'Email me a link instead'}
        </Button>
      </form>
      <p className="text-caption text-muted-foreground">
        {password === null ? 'No password needed. ' : ''}Trips already in this browser are added to your
        account.
      </p>
    </div>
  );
}

function CodeStep({ email, sentAt }: { email: string; sentAt: number }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [resending, setResending] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const input = useRef<HTMLInputElement>(null);
  const wait = Math.max(0, Math.ceil((sentAt + RESEND_AFTER_MS - now) / 1000));

  useEffect(() => {
    input.current?.focus();
  }, []);
  useEffect(() => {
    if (wait === 0) return undefined;
    const timer = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(timer);
  }, [wait, now]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (code.length < 6) {
      setError('Enter the code from the email: at least 6 digits.');
      input.current?.focus();
      return;
    }
    setError(null);
    setChecking(true);
    const outcome = await verifyEmailCode(code);
    setChecking(false);
    setError(outcome);
    if (outcome) input.current?.focus();
  };

  const resend = async () => {
    setError(null);
    setResending(true);
    const outcome = await sendSignInEmail(email);
    setResending(false);
    setNow(Date.now());
    setError(outcome);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-3 text-sm" role="status">
        <MailCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
        <p className="min-w-0 break-words">
          We sent an email to <strong>{email}</strong>. Open the link in it in this browser. If the email
          shows a code, you can type it here instead.
        </p>
      </div>
      <form className="flex flex-col gap-3" onSubmit={(e) => void submit(e)} noValidate>
        <Field label="Code from the email" error={error}>
          <Input
            ref={input}
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={12}
            className="font-mono tracking-[0.3em]"
            data-autofocus
            value={code}
            onChange={(e) => {
              setCode(e.target.value.replace(/\D/g, '').slice(0, 10));
              setError(null);
            }}
          />
        </Field>
        <Button type="submit" size="lg" fullWidth loading={checking}>
          Sign in
        </Button>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" size="sm" onClick={forgetPendingEmail}>
          Use a different email
        </Button>
        <Button
          variant="ghost"
          size="sm"
          loading={resending}
          disabled={wait > 0}
          onClick={() => void resend()}
        >
          {wait > 0 ? `Send again in ${wait}s` : 'Send again'}
        </Button>
      </div>
    </div>
  );
}

/** Google's sign-in mark, in its own colours as its branding rules ask. */
function GoogleMark() {
  return (
    <svg viewBox="0 0 18 18" aria-hidden="true" className="size-4.5">
      <path
        fill="#4285F4"
        d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z"
      />
      <path
        fill="#34A853"
        d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.33-1.58-5.04-3.71H.96v2.33A9 9 0 0 0 9 18z"
      />
      <path
        fill="#FBBC05"
        d="M3.96 10.71A5.41 5.41 0 0 1 3.68 9c0-.59.1-1.17.28-1.71V4.96H.96A9 9 0 0 0 0 9c0 1.45.35 2.82.96 4.04l3-2.33z"
      />
      <path
        fill="#EA4335"
        d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A8.65 8.65 0 0 0 9 0 9 9 0 0 0 .96 4.96l3 2.33C4.67 5.16 6.66 3.58 9 3.58z"
      />
    </svg>
  );
}
