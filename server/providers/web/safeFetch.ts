/**
 * The only way user-supplied URLs are requested.
 *
 * - DNS is resolved inside the socket's own `lookup`, so the address that was checked is the address
 *   that is connected to (no rebinding window), and the connected socket is checked again.
 * - Redirects are followed by hand and every hop is vetted like the first URL.
 * - One deadline covers the whole chain; bytes are capped before and after decompression.
 * - No cookies, no credentials, no proxy, no connection reuse.
 */
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import type { LookupFunction } from 'node:net';
import { pipeline, type Readable, type Transform } from 'node:stream';
import { constants, createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { Agent, buildConnector, request, type Dispatcher } from 'undici';
import { anySignal } from '../../lib/abort.ts';
import { abortedError } from '../../lib/errors.ts';
import { WebFetchError } from '../../types.ts';
import { isPublicAddress } from './address.ts';
import { assertSafeUrl, type UrlPolicy } from './urlGuard.ts';

export interface SafeFetchOptions extends UrlPolicy {
  userAgent: string;
  /** Cap on the body, both as received and decompressed. */
  maxBytes?: number;
  maxRedirects?: number;
  /** Test seam in place of the system resolver; never wire this to request input. */
  resolve?: (host: string, done: (err: Error | null, addresses: LookupAddress[]) => void) => void;
}

export interface SafeRequest {
  /** Which content types are acceptable. */
  accept: 'page' | 'json';
  /** The caller's own cancellation. */
  signal?: AbortSignal;
  /** Total time budget, usually shared by several requests. */
  deadline: AbortSignal;
  /** Return true to hand a redirect target back instead of requesting it. */
  stopAt?: (next: URL) => boolean;
}

export type SafeResponse =
  { kind: 'body'; url: URL; contentType: string; text: string } | { kind: 'redirect'; url: URL };

export interface SafeClient {
  /** Vets a URL with the same policy every request uses. */
  check(url: string | URL): URL;
  get(url: URL, req: SafeRequest): Promise<SafeResponse>;
}

const MAX_BYTES = 3 * 1024 * 1024;
const MAX_REDIRECTS = 5;

const ACCEPT = {
  page: {
    header: 'text/html,application/xhtml+xml,text/plain;q=0.8',
    types: /^(?:text\/html|application\/xhtml\+xml|text\/plain)$/,
  },
  json: { header: 'application/json', types: /^(?:application|text)\/(?:[\w.-]+\+)?json$/ },
} as const;

/** The site answered, but not with the page. */
export class HttpStatusError extends WebFetchError {
  readonly status: number;
  constructor(status: number) {
    super(
      status === 404 || status === 410 ? 'not_found' : 'upstream',
      `The site answered with status ${status}`,
    );
    this.status = status;
  }
}

const privateAddress = () => new WebFetchError('blocked_url', 'Private addresses are not allowed');
const tooLarge = () => new WebFetchError('too_large', 'The page is too large');

function guardedConnector(
  allowed: (address: string) => boolean,
  resolve: NonNullable<SafeFetchOptions['resolve']>,
): buildConnector.connector {
  const lookup: LookupFunction = (hostname, options, callback) => {
    resolve(hostname, (err, addresses) => {
      const first = addresses?.[0];
      if (err || !first) {
        callback(err ?? new WebFetchError('upstream', 'The host name does not resolve'), '');
      } else if (!addresses.every((a) => allowed(a.address))) {
        // one private answer condemns the name: we do not pick the "good" one
        callback(privateAddress(), '');
      } else if (options.all) {
        callback(null, addresses);
      } else {
        callback(null, first.address, first.family);
      }
    });
  };
  const connect = buildConnector({ lookup, timeout: 5_000, allowH2: false });
  return (options, callback) => {
    connect(options, (...[err, socket]) => {
      if (err) return callback(err, null);
      // second line of defence: whatever path led here, never talk to a private peer
      if (!socket.remoteAddress || !allowed(socket.remoteAddress)) {
        socket.destroy();
        return callback(privateAddress(), null);
      }
      callback(null, socket);
    });
  };
}

function header(headers: Dispatcher.ResponseData['headers'], name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value.join(', ') : value;
}

function discard(body: Readable): void {
  body.on('error', () => {});
  body.destroy();
}

function decompressor(encoding: string): Transform | undefined {
  // servers that cut a stream short are tolerated, as browsers do
  const flush = { finishFlush: constants.Z_SYNC_FLUSH };
  switch (encoding) {
    case '':
    case 'identity':
      return undefined;
    case 'gzip':
    case 'x-gzip':
      return createGunzip(flush);
    case 'deflate':
      return createInflate(flush);
    case 'br':
      return createBrotliDecompress({ finishFlush: constants.BROTLI_OPERATION_FLUSH });
    default:
      // includes stacked encodings, which only make sense for decompression bombs
      throw new WebFetchError('unsupported', 'Unsupported content encoding');
  }
}

async function* capped(source: AsyncIterable<Buffer>, max: number): AsyncIterable<Buffer> {
  let size = 0;
  for await (const chunk of source) {
    size += chunk.length;
    if (size > max) throw tooLarge();
    yield chunk;
  }
}

async function readBody(res: Dispatcher.ResponseData, max: number): Promise<Buffer> {
  const body: Readable = res.body;
  let stream: AsyncIterable<Buffer> = capped(body, max);
  try {
    const declared = Number(header(res.headers, 'content-length') ?? 0);
    if (declared > max) throw tooLarge();
    const unzip = decompressor((header(res.headers, 'content-encoding') ?? '').trim().toLowerCase());
    if (unzip) stream = pipeline(stream, unzip, () => {});
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > max) throw tooLarge();
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } finally {
    discard(body);
  }
}

function decode(buffer: Buffer, contentType: string): string {
  const declared =
    /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] ??
    /<meta[^>]{0,200}?charset\s*=\s*["']?([\w-]+)/i.exec(buffer.subarray(0, 2048).toString('latin1'))?.[1];
  // a content type can lie: binary data is not a page whatever the header says
  if (!/^utf-?16/i.test(declared ?? '') && buffer.subarray(0, 1024).includes(0)) {
    const bom = buffer[0] === 0xff ? buffer[1] === 0xfe : buffer[0] === 0xfe && buffer[1] === 0xff;
    if (!bom) throw new WebFetchError('unsupported', 'The page is not text');
    return new TextDecoder(buffer[0] === 0xff ? 'utf-16le' : 'utf-16be').decode(buffer);
  }
  try {
    return new TextDecoder(declared ?? 'utf-8').decode(buffer);
  } catch {
    return new TextDecoder().decode(buffer);
  }
}

/** Rejects when the signal fires, even while DNS or the TCP handshake is still pending. */
function raceAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('aborted'));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

const TIMEOUT_CODES = new Set([
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'ETIMEDOUT',
]);

/** Our own errors can arrive wrapped, for instance when several addresses were tried. */
function ownError(err: unknown, depth = 0): WebFetchError | undefined {
  if (err instanceof WebFetchError) return err;
  if (depth > 3 || !(err instanceof Error)) return undefined;
  const nested = err instanceof AggregateError ? (err.errors as unknown[]) : [err.cause];
  for (const inner of nested) {
    const found = ownError(inner, depth + 1);
    if (found) return found;
  }
  return undefined;
}

function failure(err: unknown, req: SafeRequest): Error {
  if (req.signal?.aborted) return abortedError(req.signal.reason);
  const own = ownError(err);
  if (own) return own;
  const code = (err as { code?: unknown } | undefined)?.code;
  if (req.deadline.aborted || (typeof code === 'string' && TIMEOUT_CODES.has(code))) {
    return new WebFetchError('timeout', 'The page took too long to load');
  }
  return new WebFetchError('upstream', 'The page could not be fetched');
}

export function createSafeClient(options: SafeFetchOptions): SafeClient {
  const { userAgent, maxBytes = MAX_BYTES, maxRedirects = MAX_REDIRECTS } = options;
  const allowed = options.isAllowedAddress ?? isPublicAddress;
  const resolve = options.resolve ?? ((host, done) => dnsLookup(host, { all: true, verbatim: true }, done));
  const agent = new Agent({
    connect: guardedConnector(allowed, resolve),
    allowH2: false,
    pipelining: 0,
    headersTimeout: 8_000,
    bodyTimeout: 8_000,
    maxHeaderSize: 32 * 1024,
  });
  const check = (url: string | URL) => assertSafeUrl(url, options);

  async function chain(start: URL, req: SafeRequest, signal: AbortSignal): Promise<SafeResponse> {
    let url = check(start);
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const res = await request(url, {
        dispatcher: agent,
        method: 'GET',
        signal,
        headers: {
          'user-agent': userAgent,
          accept: ACCEPT[req.accept].header,
          'accept-language': 'en',
          'accept-encoding': 'gzip, deflate, br',
        },
      });
      const location = header(res.headers, 'location');
      if (res.statusCode >= 300 && res.statusCode < 400 && location) {
        discard(res.body);
        let next: URL;
        try {
          next = new URL(location, url);
        } catch {
          throw new WebFetchError('upstream', 'The page redirects to something that is not an address');
        }
        url = check(next);
        if (req.stopAt?.(url)) return { kind: 'redirect', url };
        continue;
      }
      const contentType = header(res.headers, 'content-type') ?? '';
      const mime = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
      if (res.statusCode < 200 || res.statusCode >= 300) {
        discard(res.body);
        throw new HttpStatusError(res.statusCode);
      }
      if (!ACCEPT[req.accept].types.test(mime)) {
        discard(res.body);
        throw new WebFetchError('unsupported', 'That kind of content cannot be read');
      }
      const body = await readBody(res, maxBytes);
      return { kind: 'body', url, contentType: mime, text: decode(body, contentType) };
    }
    throw new WebFetchError('upstream', 'Too many redirects');
  }

  return {
    check,
    async get(url, req) {
      const signal = anySignal([req.signal, req.deadline]);
      try {
        return await raceAbort(chain(url, req, signal), signal);
      } catch (err) {
        throw failure(err, req);
      }
    },
  };
}
