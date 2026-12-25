import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { Logger } from '../types.ts';
import { toAppError, type AppError } from './errors.ts';

export interface SseOptions<E> {
  heartbeatMs?: number;
  /** Builds the in-band error event. Defaults to the `error` event of the shared stream unions. */
  onError?: (err: AppError) => E;
  logger?: Logger;
}

/**
 * Server-sent events with heartbeats, client-abort propagation and in-band errors.
 *
 * `run` gets a `send` that is safe to call after the client left, and a signal that aborts when it
 * does. The HTTP status is already 200 once streaming starts, so anything `run` throws becomes an
 * `error` event.
 */
export function sse<E extends { type: string }>(
  c: Context,
  run: (send: (event: E) => Promise<void>, signal: AbortSignal) => Promise<void>,
  opts: SseOptions<E> = {},
): Response {
  const { heartbeatMs = 15_000, onError, logger } = opts;
  c.header('X-Accel-Buffering', 'no'); // nginx-style proxies: do not buffer

  return streamSSE(c, async (stream) => {
    const abort = new AbortController();
    const request = c.req.raw.signal;
    const cancel = () => {
      if (abort.signal.aborted) return;
      abort.abort();
      stream.abort(); // releases writes that are waiting for a reader that is gone
    };
    stream.onAbort(cancel); // response body cancelled
    request.addEventListener('abort', cancel, { once: true }); // socket closed
    if (request.aborted) cancel();

    const send = async (event: E) => {
      if (abort.signal.aborted) return;
      await stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
    };
    const heartbeat = setInterval(() => void stream.write(': ping\n\n'), heartbeatMs);
    try {
      await stream.write(': open\n\n'); // flush headers through proxies early
      // a client that already left must not start (and pay for) any work
      if (!abort.signal.aborted) await run(send, abort.signal);
    } catch (err) {
      if (!abort.signal.aborted) {
        const error = toAppError(err);
        const context = { path: c.req.path, code: error.code };
        if (error.code === 'internal') logger?.error('stream failed', { ...context, error: err });
        else logger?.warn('stream failed', context);
        await send(
          onError
            ? onError(error)
            : ({
                type: 'error',
                code: error.code,
                message: error.message,
                retryable: error.retryable,
              } as unknown as E),
        );
      }
    } finally {
      clearInterval(heartbeat);
      request.removeEventListener('abort', cancel);
    }
  });
}
