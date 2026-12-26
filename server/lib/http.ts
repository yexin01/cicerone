/** Outbound HTTP for every provider: timeouts, retries, User-Agent, abort and log redaction. */
import type { Env, Logger } from '../types.ts';
import { anySignal } from './abort.ts';
import { abortedError, AppError, throwIfAborted } from './errors.ts';
import { redactText } from './logger.ts';

export interface HttpInit extends RequestInit {
  /** Per attempt, covering headers and body. Default 12000. */
  timeoutMs?: number;
  /** Extra attempts after 429/502/503/504 or a network error. Default 2. */
  retries?: number;
  signal?: AbortSignal;
  /** Short name for logs and error details, e.g. `osrm.route`. */
  label?: string;
  /** Appended to the URL; `undefined` values are skipped. */
  query?: Record<string, string | number | boolean | undefined>;
  /** Non-2xx statuses to hand back instead of throwing, e.g. `[404]`. */
  okStatuses?: readonly number[];
}

export interface Http {
  fetchJson<T>(url: string | URL, init?: HttpInit): Promise<T>;
  fetchText(url: string | URL, init?: HttpInit): Promise<string>;
  /** With `redirect: 'manual'` the 3xx response is returned rather than thrown. */
  fetchRaw(url: string | URL, init?: HttpInit): Promise<Response>;
}

const RETRY_STATUSES = new Set([429, 502, 503, 504]);
/** A service that asks for a longer break than this gets it: the caller moves on instead. */
const MAX_RETRY_AFTER_MS = 5_000;
const SECRET_HEADER = /auth|key|token|secret|cookie|password/i;

export function buildUserAgent(env: Env): string {
  const origin = env.siteUrl ?? env.contact;
  // header values must be plain ASCII, or fetch() refuses the whole request
  const comment = origin?.replace(/[^\x20-\x7e]|[()]/g, '');
  return comment ? `Cicerone/${env.version} (+${comment})` : `Cicerone/${env.version}`;
}

function retryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) ? Math.max(ms, 0) : undefined;
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortedError(signal.reason));
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortedError(signal?.reason));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function statusError(status: number, label: string | undefined): AppError {
  const details = { upstreamStatus: status, ...(label ? { service: label } : {}) };
  if (status === 429) {
    return new AppError('rate_limited', 'A data service is busy. Please try again shortly.', {
      details,
      retryable: true,
    });
  }
  return new AppError('upstream_error', `A data service answered with status ${status}.`, {
    details,
    retryable: status >= 500,
  });
}

export function createHttp(opts: {
  userAgent: string;
  logger: Logger;
  fetchImpl?: typeof fetch;
  /** First backoff step; tests shorten it. */
  retryBaseMs?: number;
}): Http {
  const { userAgent, logger, retryBaseMs = 300 } = opts;
  // resolved per call so that a test's vi.stubGlobal('fetch', ...) is picked up
  const doFetch: typeof fetch = opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  async function execute<R>(
    input: string | URL,
    init: HttpInit,
    read: (res: Response) => Promise<R>,
  ): Promise<R> {
    const {
      timeoutMs = 12_000,
      retries = 2,
      signal: caller,
      label,
      query,
      okStatuses = [],
      headers: initHeaders,
      ...rest
    } = init;

    const url = new URL(input);
    for (const [name, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(name, String(value));
    }
    const headers = new Headers(initHeaders);
    if (!headers.has('user-agent')) headers.set('User-Agent', userAgent);

    const method = rest.method ?? 'GET';
    // Query strings and coordinates say what someone searched for, such as the address on a pasted
    // booking, or where they are. Only the debug line, which production does not write, keeps them.
    const where = url.origin + url.pathname.replace(/-?\d{1,3}\.\d{3,},-?\d{1,3}\.\d{3,}/g, '*');
    const line = { label, method, url: redactText(where) };
    const loggedHeaders = Object.fromEntries(
      [...headers].map(([name, value]) => [
        name,
        SECRET_HEADER.test(name) ? '[redacted]' : redactText(value),
      ]),
    );
    // a stream body can only be sent once
    const attempts = rest.body instanceof ReadableStream ? 1 : Math.max(0, retries) + 1;

    for (let attempt = 1; ; attempt++) {
      throwIfAborted(caller);
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = anySignal([caller, timeout]);
      const started = Date.now();
      const backoff = () => retryBaseMs * 2 ** (attempt - 1) * (0.5 + Math.random());

      const failure = (err: unknown): AppError => {
        if (err instanceof AppError) return err;
        if (caller?.aborted) return abortedError(err);
        const error = timeout.aborted
          ? new AppError('timeout', 'A data service took too long to answer.', { cause: err })
          : new AppError('upstream_error', 'A data service could not be reached.', { cause: err });
        logger.warn('http failed', { ...line, attempt, code: error.code, error: err });
        return error;
      };

      let res: Response;
      try {
        res = await doFetch(url, { ...rest, headers, signal });
      } catch (err) {
        if (!caller?.aborted && !timeout.aborted && attempt < attempts) {
          logger.warn('http retry', { ...line, attempt, error: err });
          await sleep(backoff(), caller);
          continue;
        }
        throw failure(err);
      }
      logger.debug('http', {
        ...line,
        url: redactText(url.href),
        headers: loggedHeaders,
        status: res.status,
        ms: Date.now() - started,
        attempt,
      });

      const manualRedirect = rest.redirect === 'manual' && res.status >= 300 && res.status < 400;
      if (!res.ok && !manualRedirect && !okStatuses.includes(res.status)) {
        await res.body?.cancel().catch(() => {});
        const asked = retryAfterMs(res.headers.get('retry-after'));
        const worthwhile = asked === undefined || asked <= MAX_RETRY_AFTER_MS;
        if (RETRY_STATUSES.has(res.status) && attempt < attempts && worthwhile) {
          const wait = asked ?? backoff();
          logger.warn('http retry', { ...line, attempt, status: res.status, waitMs: Math.round(wait) });
          await sleep(wait, caller);
          continue;
        }
        logger.warn('http failed', { ...line, attempt, status: res.status });
        throw statusError(res.status, label);
      }

      try {
        return await read(res);
      } catch (err) {
        throw failure(err);
      }
    }
  }

  return {
    fetchJson: <T>(url: string | URL, init: HttpInit = {}) =>
      execute(url, init, async (res) => (await res.json()) as T),
    fetchText: (url, init = {}) => execute(url, init, (res) => res.text()),
    fetchRaw: (url, init = {}) => execute(url, init, (res) => Promise.resolve(res)),
  };
}
