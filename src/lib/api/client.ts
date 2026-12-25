/** Typed JSON requests against our own API. Every response is validated before it is returned. */

import type { z } from 'zod';
import { abortedError, errorFromResponse, invalidResponseError, isApiError } from './errors.ts';
import { assertSameOrigin, buildHeaders, createDeadline, failureOf, reportUnauthorized } from './request.ts';

export { setAuthTokenProvider, setUnauthorizedListener } from './request.ts';
export type { AuthTokenProvider } from './request.ts';
export { ApiError, isAbortError, isApiError, toApiError } from './errors.ts';
export type { ApiClientErrorCode } from './errors.ts';

export const DEFAULT_TIMEOUT_MS = 30_000;

export type QueryParams = Readonly<Record<string, string | number | boolean | null | undefined>>;

export interface ApiRequestOptions<S extends z.ZodType> {
  /** Defaults to POST when there is a body, GET otherwise. */
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** `undefined`, `null` and empty strings are left out. */
  query?: QueryParams;
  body?: unknown;
  schema: S;
  signal?: AbortSignal;
  /** Covers the whole exchange including reading the body. 0 disables. */
  timeoutMs?: number;
}

export function buildUrl(path: string, query?: QueryParams): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null && value !== '') params.append(key, String(value));
  }
  const search = params.toString();
  return search ? `${path}${path.includes('?') ? '&' : '?'}${search}` : path;
}

/**
 * Resolves with the response parsed by `schema`; rejects with an `ApiError` and nothing else.
 * An abort by the caller rejects with code `aborted`, which callers ignore.
 */
export async function apiFetch<S extends z.ZodType>(
  path: string,
  options: ApiRequestOptions<S>,
): Promise<z.output<S>> {
  const { query, body, schema, signal, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  const hasBody = body !== undefined;
  const method = options.method ?? (hasBody ? 'POST' : 'GET');
  assertSameOrigin(path);
  if (signal?.aborted) throw abortedError();

  const deadline = createDeadline(signal, timeoutMs);
  try {
    let response: Response;
    let text: string;
    try {
      const headers = await buildHeaders('application/json', hasBody, deadline.signal);
      response = await fetch(buildUrl(path, query), {
        method,
        headers,
        signal: deadline.signal,
        ...(hasBody ? { body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) {
        if (response.status === 401) reportUnauthorized(path);
        const error = await errorFromResponse(response);
        if (deadline.signal.aborted) throw failureOf(deadline, error);
        throw error;
      }
      text = await response.text();
    } catch (cause) {
      if (isApiError(cause)) throw cause;
      throw failureOf(deadline, cause);
    }
    if (deadline.signal.aborted) throw failureOf(deadline, undefined);

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (cause) {
      throw invalidResponseError(response.status, cause);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw invalidResponseError(response.status, parsed.error.issues);
    return parsed.data;
  } finally {
    deadline.dispose();
  }
}
