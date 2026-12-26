/**
 * POST requests answered with a Server-Sent Events stream (`EventSource` cannot POST). Each `data:`
 * line is one JSON event of a documented union; its own `type` field discriminates.
 *
 * A stream is never reconnected automatically: repeating a generation would bill the model twice and
 * duplicate output. Callers offer a retry instead.
 */

import { EventSourceParserStream } from 'eventsource-parser/stream';
import type { z } from 'zod';
import {
  ApiError,
  abortedError,
  errorFromFields,
  errorFromResponse,
  interruptedError,
  invalidResponseError,
  timeoutError,
} from './errors.ts';
import { assertSameOrigin, buildHeaders, createDeadline, failureOf, reportUnauthorized } from './request.ts';

/** Time allowed until the response starts. */
export const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;
/** Silence after which a stream counts as dead. The server sends a heartbeat every 15 s. */
export const DEFAULT_IDLE_TIMEOUT_MS = 90_000;
/** A single event larger than this means the stream is broken. A trip is well under 1 MB. */
const MAX_EVENT_CHARS = 8_000_000;

type StreamEvent = { type: string };

export interface PostSSEOptions<E extends StreamEvent> {
  schema: z.ZodType<E>;
  signal?: AbortSignal;
  /** Receives every valid event except `error`, which rejects the promise instead. */
  onEvent?: (event: Exclude<E, { type: 'error' }>) => void;
  /** Event types that complete the stream. */
  terminal?: readonly string[];
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
}

export interface SSEResult<E extends StreamEvent> {
  /** The event that completed the stream (`result` or `done`). */
  event: Extract<E, { type: 'result' | 'done' }>;
  /** Events that were unknown or invalid and therefore ignored. */
  skipped: number;
}

const streamFailure = () => ({ code: 'upstream_error' as const, message: '', retryable: true });

function typeOf(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || !('type' in value)) return undefined;
  return typeof value.type === 'string' ? value.type : undefined;
}

function parseData(data: string): unknown {
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return undefined;
  }
}

/** The in-band error of a stream, also when its code is one this build does not know. */
function inBandError(event: unknown): ApiError {
  return errorFromFields(event, 0, {
    ...streamFailure(),
    message: 'The server could not finish the request. Try again.',
  });
}

export async function postSSE<E extends StreamEvent>(
  path: string,
  body: unknown,
  options: PostSSEOptions<E>,
): Promise<SSEResult<E>> {
  const {
    schema,
    signal,
    onEvent,
    terminal = ['result', 'done'],
    connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
    idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  } = options;
  assertSameOrigin(path);
  if (signal?.aborted) throw abortedError();

  const deadline = createDeadline(signal, connectTimeoutMs);
  let reader: ReadableStreamDefaultReader<{ data: string }> | undefined;
  // Cancelling the reader settles a pending read even where the fetch implementation would not.
  const cancelReader = () => void reader?.cancel().catch(() => {});
  try {
    let response: Response;
    try {
      const headers = await buildHeaders('text/event-stream', true, deadline.signal);
      response = await fetch(path, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: deadline.signal,
      });
      if (!response.ok) {
        if (response.status === 401) reportUnauthorized(path);
        const error = await errorFromResponse(response);
        if (deadline.signal.aborted) throw failureOf(deadline, error);
        throw error;
      }
    } catch (cause) {
      if (cause instanceof ApiError) throw cause;
      throw failureOf(deadline, cause);
    }
    if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
      void response.body?.cancel().catch(() => {});
      throw invalidResponseError(response.status, 'Expected an event stream');
    }

    deadline.restart(idleTimeoutMs);
    // Heartbeat comments never become events, so silence is measured on the bytes.
    const watch = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        deadline.restart(idleTimeoutMs);
        controller.enqueue(chunk);
      },
    });
    reader = (response.body as ReadableStream<Uint8Array>)
      .pipeThrough(watch)
      .pipeThrough(new TextDecoderStream() as TransformStream<Uint8Array, string>)
      .pipeThrough(new EventSourceParserStream({ maxBufferSize: MAX_EVENT_CHARS }))
      .getReader();
    deadline.signal.addEventListener('abort', cancelReader, { once: true });
    // Aborted while the response was arriving: the listener above would never fire.
    if (deadline.signal.aborted) throw failureOf(deadline, undefined);

    let skipped = 0;
    let brokenTerminal = false;
    for (;;) {
      let chunk: ReadableStreamReadResult<{ data: string }>;
      try {
        chunk = await reader.read();
      } catch (cause) {
        if (deadline.timedOut()) throw timeoutError();
        if (deadline.signal.aborted) throw abortedError();
        throw interruptedError(cause);
      }
      // Nothing is delivered after an abort, whatever was still buffered.
      if (deadline.timedOut()) throw timeoutError();
      if (deadline.signal.aborted) throw abortedError();
      if (chunk.done) break;

      const data = parseData(chunk.value.data);
      const parsed = schema.safeParse(data);
      if (!parsed.success) {
        const type = typeOf(data);
        if (type === 'error') throw inBandError(data);
        if (type !== undefined && terminal.includes(type)) brokenTerminal = true;
        skipped += 1;
        continue;
      }
      const event = parsed.data;
      // with what the schema does not name and therefore drops, such as how long to wait
      if (event.type === 'error') throw inBandError({ ...(data as object), ...event });
      onEvent?.(event as Exclude<E, { type: 'error' }>);
      if (terminal.includes(event.type)) {
        return { event: event as Extract<E, { type: 'result' | 'done' }>, skipped };
      }
    }
    throw brokenTerminal ? invalidResponseError(response.status, 'Invalid final event') : interruptedError();
  } finally {
    deadline.signal.removeEventListener('abort', cancelReader);
    cancelReader();
    deadline.dispose();
  }
}
