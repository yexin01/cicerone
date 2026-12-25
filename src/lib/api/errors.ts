/**
 * The one error type of the data layer. `message` is always safe to show to a traveler: it comes
 * from our own server or from the fixed texts below, never from a raw upstream body.
 */

import { ApiErrorCodeSchema } from '../../../shared/api.ts';
import type { ApiErrorCode } from '../../../shared/api.ts';

export type ApiClientErrorCode = ApiErrorCode | 'network' | 'invalid_response';

export interface ApiErrorInit {
  /** HTTP status of the response; 0 when there was none (network failure, abort, in-stream error). */
  status?: number;
  retryable?: boolean;
  retryAfterSeconds?: number;
  details?: unknown;
  cause?: unknown;
}

export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly code: ApiClientErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly retryAfterSeconds: number | undefined;
  /** For logs and debugging only. Never render this. */
  readonly details: unknown;

  constructor(code: ApiClientErrorCode, message: string, init: ApiErrorInit = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause });
    this.code = code;
    this.status = init.status ?? 0;
    this.retryable = init.retryable ?? false;
    this.retryAfterSeconds = init.retryAfterSeconds;
    this.details = init.details;
  }
}

const MESSAGES = {
  network: 'Could not reach the server. Check your connection and try again.',
  offline: 'You appear to be offline. Reconnect and try again.',
  interrupted: 'The connection was lost before the answer was complete. Try again.',
  timeout: 'The request took too long. Try again.',
  aborted: 'The request was cancelled.',
  invalid: 'The server sent an answer the app could not read. Reload the page if this keeps happening.',
} as const;

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/** True when the caller itself cancelled the work. Such an error is never shown to the traveler. */
export function isAbortError(error: unknown): boolean {
  if (error instanceof ApiError) return error.code === 'aborted';
  // Matched by name: the DOMException of another realm is not `instanceof DOMException`.
  return typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError';
}

export function abortedError(): ApiError {
  return new ApiError('aborted', MESSAGES.aborted);
}

export function timeoutError(status = 0): ApiError {
  return new ApiError('timeout', MESSAGES.timeout, { status, retryable: true });
}

export function networkError(cause?: unknown): ApiError {
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  return new ApiError('network', offline ? MESSAGES.offline : MESSAGES.network, { retryable: true, cause });
}

export function interruptedError(cause?: unknown): ApiError {
  return new ApiError('network', MESSAGES.interrupted, { retryable: true, cause });
}

export function invalidResponseError(status: number, details?: unknown): ApiError {
  return new ApiError('invalid_response', MESSAGES.invalid, { status, retryable: true, details });
}

/** Wraps anything that was thrown, so callers can rely on `ApiError` alone. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (isAbortError(error)) return abortedError();
  return new ApiError('internal', 'Something went wrong in the app. Try again.', {
    retryable: true,
    cause: error,
  });
}

interface StatusDefault {
  code: ApiClientErrorCode;
  message: string;
  retryable: boolean;
}

function statusDefault(status: number): StatusDefault {
  const of = (code: ApiClientErrorCode, message: string, retryable = false) => ({ code, message, retryable });
  switch (status) {
    case 401:
      return of('unauthorized', 'Sign in to continue.');
    case 403:
      return of('unauthorized', 'You do not have access to this.');
    case 404:
      return of('not_found', 'That could not be found.');
    case 408:
    case 504:
      return of('timeout', MESSAGES.timeout, true);
    case 413:
      return of('too_large', 'That is too large to send. Try something smaller.');
    case 429:
      return of('rate_limited', 'Too many requests. Wait a moment and try again.', true);
    case 500:
      return of('internal', 'The server ran into a problem. Try again.', true);
    case 502:
      return of('upstream_error', 'A service we depend on failed. Try again.', true);
    case 503:
      return of('provider_unavailable', 'The service is temporarily unavailable. Try again.', true);
    default:
      return status >= 500
        ? of('upstream_error', 'The server ran into a problem. Try again.', true)
        : of('bad_request', 'The request was rejected.');
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const seconds = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.ceil(value) : undefined;

/** `Retry-After` is either a number of seconds or an HTTP date. */
export function parseRetryAfter(header: string | null, now = Date.now()): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, Math.ceil((date - now) / 1000));
}

/**
 * Builds an error from the fields of an `ApiErrorBody` (or of an in-stream `error` event), tolerating
 * codes this build does not know yet.
 */
export function errorFromFields(
  fields: unknown,
  status: number,
  fallback: StatusDefault = statusDefault(status),
  headerRetryAfter?: number,
): ApiError {
  const body = isRecord(fields) ? fields : {};
  const code = ApiErrorCodeSchema.safeParse(body.code);
  const details = isRecord(body.details) ? body.details : {};
  const message = typeof body.message === 'string' && body.message.trim() ? body.message : fallback.message;
  return new ApiError(code.success ? code.data : fallback.code, message, {
    status,
    retryable: typeof body.retryable === 'boolean' ? body.retryable : fallback.retryable,
    retryAfterSeconds:
      seconds(body.retryAfterSeconds) ?? seconds(details.retryAfterSeconds) ?? headerRetryAfter,
    details: body.details,
  });
}

/** Reads the error of a non-2xx response. A body that is not `ApiErrorBody` still yields a sane one. */
export async function errorFromResponse(response: Response): Promise<ApiError> {
  let body: unknown;
  try {
    body = JSON.parse(await response.text());
  } catch {
    body = undefined;
  }
  return errorFromFields(
    isRecord(body) ? body.error : undefined,
    response.status,
    statusDefault(response.status),
    parseRetryAfter(response.headers.get('retry-after')),
  );
}
