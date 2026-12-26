import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import type { ApiErrorBody, ApiErrorCode } from '../../shared/api.ts';
import { LlmError, WebFetchError } from '../types.ts';

const DEFAULTS: Record<ApiErrorCode, { status: number; retryable: boolean }> = {
  bad_request: { status: 400, retryable: false },
  unauthorized: { status: 401, retryable: false },
  not_found: { status: 404, retryable: false },
  rate_limited: { status: 429, retryable: true },
  too_large: { status: 413, retryable: false },
  blocked_url: { status: 400, retryable: false },
  llm_not_configured: { status: 503, retryable: false },
  provider_unavailable: { status: 503, retryable: false },
  upstream_error: { status: 502, retryable: true },
  invalid_model_output: { status: 502, retryable: true },
  timeout: { status: 504, retryable: true },
  aborted: { status: 499, retryable: false },
  internal: { status: 500, retryable: false },
};

export interface AppErrorOptions {
  status?: number;
  retryable?: boolean;
  /** Sent to the client: never put secrets or upstream bodies here. */
  details?: unknown;
  cause?: unknown;
}

/** An error whose `message` is safe to show to the user. */
export class AppError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly details?: unknown;

  constructor(code: ApiErrorCode, message: string, opts: AppErrorOptions = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'AppError';
    this.code = code;
    this.status = opts.status ?? DEFAULTS[code].status;
    this.retryable = opts.retryable ?? DEFAULTS[code].retryable;
    this.details = opts.details;
  }
}

export function abortedError(cause?: unknown): AppError {
  return new AppError('aborted', 'The request was cancelled.', { cause });
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortedError(signal.reason);
}

// Upstream messages can carry request URLs, keys or prompt text, so each code gets our own wording.
function fromLlmError(err: LlmError): AppError {
  const cause = err;
  switch (err.code) {
    case 'not_configured':
      return new AppError('llm_not_configured', 'No AI model is configured on this server.', { cause });
    case 'rate_limited':
      // "used up for today" and "try again in a moment" call for different things of the traveler
      return new AppError(
        'rate_limited',
        err.publicMessage ?? 'The AI service is busy. Please try again in a moment.',
        { cause, retryable: err.retryable },
      );
    case 'overloaded':
      return new AppError('provider_unavailable', 'The AI service is overloaded. Please try again shortly.', {
        cause,
        retryable: true,
      });
    case 'invalid_output':
      return new AppError('invalid_model_output', 'The AI answer could not be read. Please try again.', {
        cause,
      });
    case 'safety_blocked':
      return new AppError('bad_request', 'The AI model declined this request. Try rewording it.', { cause });
    case 'grounding_unavailable':
    case 'unsupported':
      return new AppError('provider_unavailable', 'The AI service cannot do this with the current setup.', {
        cause,
      });
    case 'aborted':
      return abortedError(cause);
    case 'timeout':
      return new AppError('timeout', 'The AI service took too long to answer.', { cause });
    case 'upstream':
      return new AppError('upstream_error', err.publicMessage ?? 'The AI service returned an error.', {
        cause,
        retryable: err.retryable,
      });
  }
}

function fromWebFetchError(err: WebFetchError): AppError {
  const cause = err;
  switch (err.code) {
    case 'blocked_url':
      return new AppError('blocked_url', 'That address cannot be opened.', { cause });
    case 'not_found':
      return new AppError('not_found', 'That page does not exist. Check the link.', { cause });
    case 'too_large':
      return new AppError('too_large', 'That page is too large to read.', { cause });
    case 'timeout':
      return new AppError('timeout', 'That page took too long to load.', { cause });
    case 'unsupported':
      return new AppError('bad_request', 'That kind of link is not supported.', { cause });
    case 'upstream':
      return new AppError('upstream_error', 'That page could not be fetched.', { cause });
  }
}

function fromHttpException(err: HTTPException): AppError {
  const cause = err;
  if (err.status === 401) return new AppError('unauthorized', 'Please sign in to continue.', { cause });
  if (err.status === 404) return new AppError('not_found', 'Not found.', { cause });
  if (err.status === 413) return new AppError('too_large', 'The request is too large.', { cause });
  if (err.status < 500) {
    return new AppError('bad_request', 'The request could not be read.', { cause, status: err.status });
  }
  return new AppError('internal', 'Something went wrong on our side.', { cause });
}

const SHOWN_ISSUES = 8;

/** A large body can be wrong in hundreds of thousands of places; a few of them say enough. */
export function describeIssues(error: z.ZodError): string {
  const { issues } = error;
  const more = issues.length - SHOWN_ISSUES;
  const shown = z.prettifyError(new z.ZodError(issues.slice(0, SHOWN_ISSUES)));
  return more > 0 ? `${shown}\n(and ${more} more)` : shown;
}

/** Maps anything that can be thrown to a client-safe `AppError`. */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof LlmError) return fromLlmError(err);
  if (err instanceof WebFetchError) return fromWebFetchError(err);
  if (err instanceof z.ZodError) return new AppError('bad_request', describeIssues(err), { cause: err });
  if (err instanceof HTTPException) return fromHttpException(err);
  if (err instanceof Error && err.name === 'AbortError') return abortedError(err);
  if (err instanceof Error && err.name === 'TimeoutError') {
    return new AppError('timeout', 'The request took too long.', { cause: err });
  }
  return new AppError('internal', 'Something went wrong on our side.', { cause: err });
}

export function errorBody(err: AppError): ApiErrorBody {
  return {
    error: {
      code: err.code,
      message: err.message,
      retryable: err.retryable,
      ...(err.details === undefined ? {} : { details: err.details }),
    },
  };
}

/** JSON error response for a route handler or middleware. */
export function errorResponse(c: Context, err: AppError) {
  return c.json(errorBody(err), err.status as ContentfulStatusCode);
}
