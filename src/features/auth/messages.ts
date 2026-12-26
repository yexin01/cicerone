/** Sign-in failures in words that say what to do. The server's own text is not shown. */

const OFFLINE = 'Could not reach the sign-in service. Check your connection and try again.';
const STALE_LINK =
  'That sign-in link has expired, was used already, or was opened in a different browser. Ask for a new one.';

const BY_CODE: Record<string, string> = {
  over_email_send_rate_limit: 'Too many emails were sent. Wait a few minutes and try again.',
  over_request_rate_limit: 'Too many attempts. Wait a minute and try again.',
  otp_expired: 'That code is wrong or has expired. Ask for a new one.',
  otp_disabled: 'Sign-in by email is turned off on this server.',
  email_provider_disabled: 'Sign-in by email is turned off on this server.',
  signup_disabled: 'This server is not accepting new accounts.',
  email_address_invalid: 'That email address was not accepted. Check it and try again.',
  email_address_not_authorized: 'This server cannot send email to that address yet.',
  validation_failed: 'That was not accepted. Check what you typed and try again.',
  provider_disabled: 'That sign-in option is turned off on this server.',
  oauth_provider_not_supported: 'That sign-in option is turned off on this server.',
  user_banned: 'This account has been blocked.',
  invalid_credentials:
    'That email and password do not match. If you never set a password, use the email link instead.',
  email_not_confirmed: 'This email address was never confirmed. Use the email link instead.',
  flow_state_not_found: STALE_LINK,
  flow_state_expired: STALE_LINK,
  bad_code_verifier: STALE_LINK,
  pkce_code_verifier_not_found: STALE_LINK,
};

export const STALE_LINK_MESSAGE = STALE_LINK;

const field = (error: unknown, key: 'code' | 'status' | 'name' | 'message'): unknown =>
  typeof error === 'object' && error !== null && key in error
    ? (error as Record<string, unknown>)[key]
    : undefined;

export function authMessage(error: unknown): string {
  const code = field(error, 'code');
  if (typeof code === 'string' && Object.hasOwn(BY_CODE, code)) return BY_CODE[code]!;
  const status = field(error, 'status');
  if (status === 429) return BY_CODE.over_request_rate_limit!;
  const name = field(error, 'name');
  if (status === 0 || name === 'AuthRetryableFetchError' || name === 'TypeError') return OFFLINE;
  return 'Sign-in did not work. Try again in a moment.';
}
